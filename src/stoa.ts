import { isAddress, parseUnits } from "viem";
import type { Address } from "viem";
import type { PaymentVerification, ServiceCallResult, ServiceListing, StoaCallResponse, StoaPayQuote, X402Requirement } from "./types.js";

const STOA_API = "https://stoadex.com";
const RETRYABLE = new Set([429, 502, 503]);
const TIMEOUT_MS = 15_000;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  try {
    return text ? JSON.parse(text) as unknown : {};
  } catch {
    return { message: text.slice(0, 1_000) };
  }
}

function parseService(value: unknown): ServiceListing {
  if (!isRecord(value)
    || typeof value.id !== "string"
    || typeof value.name !== "string"
    || typeof value.summary !== "string"
    || typeof value.category !== "string"
    || typeof value.endpoint !== "string"
    || typeof value.price !== "string"
    || typeof value.wallet !== "string"
    || !isAddress(value.wallet)) {
    throw new Error("Stoa returned a malformed service listing.");
  }
  return {
    id: value.id,
    name: value.name,
    summary: value.summary,
    category: value.category,
    endpoint: value.endpoint,
    price: value.price,
    wallet: value.wallet,
    active: value.active === true,
    ...(typeof value.docs === "string" ? { docs: value.docs } : {}),
    ...(typeof value.calls === "number" ? { calls: value.calls } : {}),
  };
}

export function parse402Body(body: unknown): X402Requirement | null {
  if (!isRecord(body)) return null;
  const direct = body.x402;
  const accepts = body.accepts;
  const candidate = isRecord(direct)
    ? direct
    : Array.isArray(accepts) ? accepts.find(isRecord) : undefined;
  if (!isRecord(candidate)
    || typeof candidate.network !== "string"
    || typeof candidate.asset !== "string"
    || typeof candidate.payTo !== "string"
    || typeof candidate.maxAmountRequired !== "string"
    || typeof candidate.nonce !== "string"
    || !isRecord(candidate.sign)
    || !isRecord(candidate.sign.domain)
    || !isRecord(candidate.sign.message)
    || !isRecord(candidate.header)
    || typeof candidate.header["X-Stoa-Pay"] !== "string") return null;
  return candidate as unknown as X402Requirement;
}

export async function parse402(response: Response): Promise<X402Requirement | null> {
  if (response.status !== 402) return null;
  return parse402Body(await response.clone().json().catch(() => null));
}

export class StoaHttpError extends Error {
  constructor(readonly status: number, message: string, readonly body: unknown) {
    super(message);
    this.name = "StoaHttpError";
  }
}

export class StoaClient {
  constructor(private readonly baseUrl = STOA_API) {}

  private async getJson(path: string, init: RequestInit = {}): Promise<{ response: Response; body: unknown }> {
    const url = new URL(path, this.baseUrl);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const headers = new Headers(init.headers);
      if (!headers.has("accept")) headers.set("accept", "application/json");
      const response = await fetch(url, {
        ...init,
        headers,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const rateLimit = ["x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset"]
        .map((name) => response.headers.get(name) ? `${name}=${response.headers.get(name)}` : null)
        .filter((value): value is string => value !== null)
        .join(" ");
      console.log(`[${new Date().toISOString()}] Stoa ${init.method ?? "GET"} ${url.pathname} -> ${response.status}${rateLimit ? ` ${rateLimit}` : ""}`);
      const body = parseJson(await response.text());
      if (RETRYABLE.has(response.status) && attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      if (!response.ok && response.status !== 402) {
        const message = isRecord(body) && typeof body.error === "string" ? body.error : response.statusText;
        throw new StoaHttpError(response.status, message, body);
      }
      return { response, body };
    }
    throw new Error("Stoa request exhausted its retry limit.");
  }

  async listServices(): Promise<ServiceListing[]> {
    const { body } = await this.getJson("/api/v1/services");
    if (!isRecord(body) || !Array.isArray(body.services)) throw new Error("Stoa returned no services array.");
    return body.services.map(parseService);
  }

  async getCall(id: string): Promise<StoaCallResponse> {
    const { response, body } = await this.getJson(`/api/v1/services/${encodeURIComponent(id)}/call`);
    if (response.status === 402) {
      const requirement = parse402Body(body);
      throw new StoaHttpError(402, requirement ? "Service call request returned HTTP 402 with payment terms." : "Service call request returned an unparseable HTTP 402.", body);
    }
    if (!isRecord(body) || !isRecord(body.service) || !isRecord(body.x402)) {
      const requirement = parse402Body(body);
      if (!requirement) throw new Error("Stoa returned a malformed call request.");
      throw new Error("Stoa returned payment terms without the service listing.");
    }
    return body as unknown as StoaCallResponse;
  }

  async getPaymentQuote(
    payLink: string,
    token: Address,
    payer: Address,
  ): Promise<StoaPayQuote> {
    const link = new URL(payLink);
    if (link.protocol !== "https:" || link.hostname !== "stoadex.com" || link.pathname !== "/pay") {
      throw new Error("Expected a Stoa Pay link from https://stoadex.com/pay.");
    }
    const amount = link.searchParams.get("amount");
    const recipient = link.searchParams.get("to");
    const id = link.searchParams.get("id");
    if (!amount || !recipient || !id) throw new Error("Stoa Pay link is missing amount, recipient, or request ID.");
    const amountBaseUnits = parseUnits(amount, 6).toString();
    const params = new URLSearchParams({ token, amount: amountBaseUnits, payer, to: recipient, id });
    const payoutToken = link.searchParams.get("get");
    if (payoutToken) params.set("get", payoutToken);
    const { body } = await this.getJson(`/api/pay/quote?${params}`);
    if (!isRecord(body) || !isRecord(body.tx) || !isRecord(body.payment)
      || typeof body.tx.to !== "string" || !isAddress(body.tx.to)
      || typeof body.tx.chainId !== "number" || typeof body.tx.value !== "string"
      || typeof body.tx.data !== "string" || !/^0x[0-9a-fA-F]*$/.test(body.tx.data)
      || typeof body.payment.amount !== "string" || typeof body.payment.to !== "string"
      || typeof body.payment.get !== "string" || typeof body.payment.minOut !== "string") {
      throw new Error("Stoa returned a malformed payment quote.");
    }
    return body as unknown as StoaPayQuote;
  }

  async verifyPayment(serviceId: string, paymentHeader: string, consume = false): Promise<PaymentVerification> {
    const url = new URL("/api/v1/services/verify", this.baseUrl);
    url.search = new URLSearchParams({
      service: serviceId,
      pay: paymentHeader,
      consume: consume ? "1" : "0",
    }).toString();
    const { body } = await this.getJson(url.pathname + url.search);
    if (!isRecord(body) || typeof body.paid !== "boolean") throw new Error("Stoa returned a malformed verification response.");
    return body as unknown as PaymentVerification;
  }

  async callService(endpoint: string, paymentHeader?: string, tokenAddress?: string): Promise<ServiceCallResult> {
    const url = new URL(endpoint);
    if (tokenAddress) url.searchParams.set("token", tokenAddress);
    const headers: Record<string, string> = { accept: "application/json" };
    if (paymentHeader) headers["X-Stoa-Pay"] = paymentHeader;
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await response.text();
    const body = parseJson(text);
    console.log(`[${new Date().toISOString()}] Service GET ${url.pathname} -> ${response.status}`);
    return {
      status: response.status,
      body,
      headers: Object.fromEntries(response.headers.entries()),
    };
  }
}
