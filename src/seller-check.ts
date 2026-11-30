import type { PaymentVerification } from "./types.js";

const STOA_API = "https://stoadex.com";

export async function verifyIncomingPayment(request: Request, serviceId: string): Promise<Response | null> {
  const paymentHeader = request.headers.get("X-Stoa-Pay");
  if (!paymentHeader) {
    return Response.json({ error: "payment required", buy: `${STOA_API}/api/v1/services/${encodeURIComponent(serviceId)}/call` }, { status: 402 });
  }
  const url = new URL("/api/v1/services/verify", STOA_API);
  url.search = new URLSearchParams({ service: serviceId, pay: paymentHeader, consume: "1" }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  const result = await response.json() as PaymentVerification;
  if (!response.ok || !result.paid) {
    return Response.json({ error: "payment not found", why: result.why ?? null }, { status: 402 });
  }
  if (!result.accept) return Response.json({ error: "this payment was already used" }, { status: 409 });
  return null;
}

export async function handlePaidServiceCall(
  request: Request,
  serviceId: string,
  work: (request: Request) => Promise<unknown>,
): Promise<Response> {
  const rejected = await verifyIncomingPayment(request, serviceId);
  if (rejected) return rejected;
  return Response.json(await work(request));
}
