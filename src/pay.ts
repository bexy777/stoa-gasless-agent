import { mkdir, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import {
  createPublicClient,
  formatUnits,
  getAddress,
  http,
  parseUnits,
  type Address,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { RuntimeConfig } from "./config.js";
import { buildAuth, buildPaymentHeader, signAuth } from "./eip3009.js";
import { robinhoodChain, USDG_ABI } from "./network.js";
import { submitAuthorization, submitStoaPayTransaction, validateStoaPayQuote } from "./relay.js";
import { StoaClient } from "./stoa.js";
import type { PaymentVerification, ServiceCallResult, ServiceListing, StoaPayQuote, X402Requirement } from "./types.js";

export interface BuyOptions {
  service?: string;
  value?: string;
  method: "gasless" | "stoa-pay";
  dryRun: boolean;
  signOnly: boolean;
  live: boolean;
  negativeTests: boolean;
}

function logStep(message: string): void {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

function usdAmount(value: string, label: string): bigint {
  if (!/^\d+(?:\.\d{1,6})?$/.test(value)) throw new Error(`${label} must be a USDG amount with up to six decimal places.`);
  return parseUnits(value, 6);
}

function comparePrice(a: ServiceListing, b: ServiceListing): number {
  const left = usdAmount(a.price, "service price");
  const right = usdAmount(b.price, "service price");
  return left < right ? -1 : left > right ? 1 : 0;
}

function chooseService(services: ServiceListing[], selector: string): ServiceListing {
  const active = services.filter((service) => service.active).sort(comparePrice);
  if (selector === "cheapest") {
    if (!active[0]) throw new Error("No active Stoa services are listed.");
    return active[0];
  }
  if (selector === "example") {
    const example = active.find((service) => new URL(service.endpoint).pathname === "/api/v1/services/example/brief");
    if (example) return example;
    if (!active[0]) throw new Error("The example service is unavailable and no active fallback service is listed.");
    logStep(`Example service is unavailable; falling back to the cheapest active listing (${active[0].id}).`);
    return active[0];
  }
  const selected = active.find((service) => service.id === selector);
  if (!selected) throw new Error(`Active Stoa service not found: ${selector}`);
  return selected;
}

function serviceEndpoint(service: ServiceListing, tokenAddress?: Address): URL {
  const endpoint = new URL(service.endpoint);
  if (endpoint.protocol !== "https:") throw new Error("Refusing to send a payment header to a non-HTTPS endpoint.");
  if (endpoint.pathname === "/api/v1/services/example/brief") {
    if (!tokenAddress) throw new Error("The Stoa example brief requires TOKEN_ADDRESS in .env.");
    endpoint.searchParams.set("token", tokenAddress);
  }
  return endpoint;
}

async function confirm(phrase: string, explanation: string): Promise<void> {
  console.log(explanation);
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(`Type ${phrase} to continue: `);
    if (answer.trim() !== phrase) throw new Error("Confirmation did not match; no transaction was submitted.");
  } finally {
    rl.close();
  }
}

export function assertReplayRejected(status: number, verification: PaymentVerification): true {
  if (status !== 409 || verification.paid !== true || verification.used !== true || verification.accept !== false) {
    throw new Error(`Replay protection did not match: expected HTTP 409 and paid=true, used=true, accept=false (got HTTP ${status}).`);
  }
  return true;
}

function printableAuthorization(signed: Awaited<ReturnType<typeof signAuth>>, header: string): Record<string, unknown> {
  return {
    domain: signed.domain,
    primaryType: signed.primaryType,
    message: {
      ...signed.message,
      value: signed.message.value.toString(),
      validAfter: signed.message.validAfter.toString(),
      validBefore: signed.message.validBefore.toString(),
    },
    signature: { v: signed.v, r: signed.r, s: signed.s },
    headerPreview: header,
  };
}

function callSummary(result: ServiceCallResult): Record<string, unknown> {
  return { status: result.status, body: result.body };
}

async function runNegativeTests(
  stoa: StoaClient,
  config: RuntimeConfig,
  service: ServiceListing,
  payerAddress: Address,
): Promise<Record<string, unknown>> {
  const relayerKey = config.relayerPrivateKey;
  if (!relayerKey) throw new Error("RELAYER_PRIVATE_KEY is required for negative underpayment proof.");

  const underpayCall = await stoa.getCall(service.id);
  const underpayPrice = BigInt(underpayCall.x402.maxAmountRequired);
  if (underpayPrice <= 1n) throw new Error("Cannot form a positive underpayment authorization for this service.");
  const underpayValue = underpayPrice - 1n;
  const underpayAuth = buildAuth(underpayCall.x402, payerAddress);
  const underpaySigned = await signAuth({
    ...underpayAuth,
    message: { ...underpayAuth.message, value: underpayValue },
  }, config.privateKey);
  const underpayHeader = buildPaymentHeader(underpayCall.x402, service.id, payerAddress);
  const underpayDisplay = formatUnits(underpayValue, 6);
  await confirm(
    `UNDERPAY ${underpayDisplay} USDG`,
    `Negative test will irreversibly transfer ${underpayDisplay} USDG to the seller (one base unit below the ${formatUnits(underpayPrice, 6)} USDG price), plus relayer gas. It will not buy a service call.`,
  );
  const underpayReceipt = await submitAuthorization(underpaySigned, config.rpcUrl, relayerKey);
  const underpayVerify = await stoa.verifyPayment(service.id, underpayHeader, false);
  const underpayRejected = underpayVerify.paid === false;

  const expiredCall = await stoa.getCall(service.id);
  const expiredAuthBase = buildAuth(expiredCall.x402, payerAddress, undefined, Math.floor(Date.now() / 1_000) - 7_200);
  const expiredSigned = await signAuth(expiredAuthBase, config.privateKey);
  const relayer = privateKeyToAccount(relayerKey);
  const publicClient = createPublicClient({ chain: robinhoodChain, transport: http(config.rpcUrl) });
  let expiredRejected = false;
  let expiredReason = "";
  try {
    await publicClient.simulateContract({
      account: relayer,
      address: expiredSigned.domain.verifyingContract,
      abi: USDG_ABI,
      functionName: "transferWithAuthorization",
      args: [
        expiredSigned.message.from,
        expiredSigned.message.to,
        expiredSigned.message.value,
        expiredSigned.message.validAfter,
        expiredSigned.message.validBefore,
        expiredSigned.message.nonce,
        expiredSigned.v,
        expiredSigned.r,
        expiredSigned.s,
      ],
    });
    expiredReason = "Simulation unexpectedly succeeded.";
  } catch (error) {
    expiredRejected = true;
    expiredReason = error instanceof Error ? error.message : String(error);
  }

  return {
    underpayment: {
      txHash: underpayReceipt.txHash,
      blockNumber: underpayReceipt.blockNumber.toString(),
      valueBaseUnits: underpayValue.toString(),
      servicePriceBaseUnits: underpayPrice.toString(),
      verify: underpayVerify,
      rejectedAsUnderpaid: underpayRejected,
    },
    expiredAuthorization: {
      simulatedValidBefore: expiredSigned.message.validBefore.toString(),
      rejected: expiredRejected,
      reason: expiredReason,
      noTransactionBroadcast: true,
    },
  };
}

export async function runBuyer(config: RuntimeConfig, options: BuyOptions): Promise<void> {
  const stoa = new StoaClient();
  logStep("Discovering active Stoa services.");
  const services = await stoa.listServices();
  const service = chooseService(services, options.service ?? config.serviceId);
  logStep(`Selected ${service.name} (${service.id}) at ${service.price} USDG per call.`);
  const call = await stoa.getCall(service.id);
  if (call.service.id !== service.id
    || call.service.wallet.toLowerCase() !== service.wallet.toLowerCase()
    || call.service.endpoint !== service.endpoint
    || usdAmount(call.service.price, "live /call price") !== usdAmount(service.price, "directory price")) {
    throw new Error("The live /call response does not match the selected directory listing.");
  }
  const x402: X402Requirement = call.x402;
  const asset = getAddress(x402.asset);
  const payTo = getAddress(x402.payTo);
  if (payTo.toLowerCase() !== service.wallet.toLowerCase()) throw new Error("x402 payTo does not match the seller wallet in the directory.");
  const endpoint = serviceEndpoint(service, config.tokenAddress);
  const payer = privateKeyToAccount(config.privateKey);
  const requestedValue = options.value ? usdAmount(options.value, "--value") : BigInt(x402.maxAmountRequired);
  const minimumPrice = BigInt(x402.maxAmountRequired);
  if (minimumPrice !== usdAmount(call.service.price, "x402 service price")) {
    throw new Error("x402.maxAmountRequired does not match the live service price.");
  }
  if (requestedValue < minimumPrice) throw new Error("--value cannot be lower than x402.maxAmountRequired.");
  if (requestedValue <= 0n) throw new Error("Authorization amount must be positive.");
  if (options.method === "stoa-pay" && requestedValue !== minimumPrice) {
    throw new Error("--value is not supported by the Stoa Pay fallback; it pays the exact amount in the Stoa Pay link.");
  }
  if (options.signOnly && options.method !== "gasless") throw new Error("--sign-only is available only for the gasless EIP-3009 method.");
  if (options.negativeTests && options.method !== "gasless") throw new Error("--negative-tests requires --method gasless.");

  const publicClient = createPublicClient({ chain: robinhoodChain, transport: http(config.rpcUrl) });
  const actualChainId = await publicClient.getChainId();
  if (actualChainId !== config.chainId) throw new Error(`RPC chain ID mismatch: expected ${config.chainId}, received ${actualChainId}.`);
  const balance = await publicClient.readContract({ address: asset, abi: USDG_ABI, functionName: "balanceOf", args: [payer.address] });
  if (balance < requestedValue) {
    throw new Error(`Payer USDG balance is ${formatUnits(balance, 6)}; this authorization needs ${formatUnits(requestedValue, 6)}.`);
  }

  let signed: Awaited<ReturnType<typeof signAuth>> | null = null;
  let paymentHeader: string;
  let normalQuote: StoaPayQuote | null = null;
  let validBefore: bigint | null = null;
  if (options.method === "gasless") {
    const authorization = buildAuth(x402, payer.address, requestedValue);
    validBefore = authorization.message.validBefore;
    signed = await signAuth(authorization, config.privateKey);
    paymentHeader = buildPaymentHeader(x402, service.id, payer.address);
  } else {
    if (!call.pay?.link) throw new Error("Stoa did not return the normal Stoa Pay link needed for fallback mode.");
    normalQuote = await stoa.getPaymentQuote(call.pay.link, asset, payer.address);
    validateStoaPayQuote(normalQuote, asset, payer.address, payTo, minimumPrice);
    paymentHeader = call.pay.link;
  }

  const amount = formatUnits(requestedValue, 6);
  const terms = {
    method: options.method,
    service: service.name,
    serviceId: service.id,
    price: `${formatUnits(minimumPrice, 6)} USDG`,
    authorizedValue: `${amount} USDG`,
    payTo,
    asset,
    nonce: options.method === "gasless" ? x402.nonce : undefined,
    validBefore: validBefore === null ? undefined : `${validBefore.toString()} (${new Date(Number(validBefore) * 1_000).toISOString()})`,
    domain: options.method === "gasless" ? x402.sign.domain : undefined,
    rpcChainId: actualChainId,
    payer: payer.address,
    relayer: options.method === "gasless" && config.relayerPrivateKey ? privateKeyToAccount(config.relayerPrivateKey).address : undefined,
    fallbackQuote: options.method === "stoa-pay" ? normalQuote : undefined,
  };
  logStep(`Payment terms:\n${JSON.stringify(terms, null, 2)}`);
  logStep(`Payer ${payer.address} holds ${formatUnits(balance, 6)} USDG.`);
  if (options.method === "gasless") logStep("Payer signs only; the distinct relayer will pay ETH gas.");
  else logStep("Normal Stoa Pay fallback selected; the payer wallet itself must pay ETH gas.");
  if (signed) logStep("EIP-712 signature recovered to the payer address.");

  if (options.signOnly || options.dryRun) {
    console.log(JSON.stringify({
      mode: options.signOnly ? "sign-only" : "dry-run",
      service: { id: service.id, name: service.name, endpoint: endpoint.toString() },
      ...(signed ? { authorization: printableAuthorization(signed, paymentHeader) } : { paymentHeader, unsignedQuote: normalQuote }),
      transactionSent: false,
      serviceCalled: false,
    }, null, 2));
    return;
  }
  if (!options.live) throw new Error("Choose --dry-run, --sign-only, or explicit --live mode.");

  let receipt;
  if (options.method === "gasless") {
    if (!config.relayerPrivateKey) throw new Error("Live gasless payment requires RELAYER_PRIVATE_KEY; fund that separate wallet with ETH for gas.");
    const relayer = privateKeyToAccount(config.relayerPrivateKey);
    if (relayer.address.toLowerCase() === payer.address.toLowerCase()) {
      throw new Error("RELAYER_PRIVATE_KEY must belong to a different wallet than PRIVATE_KEY.");
    }
    if (!signed) throw new Error("Missing signed authorization for gasless payment.");
    await confirm(`LIVE ${amount} USDG`, `Ready to pay ${amount} USDG to ${payTo} for ${service.name}. This payment cannot be reversed. The separate relayer pays ETH gas.`);
  } else {
    if (!normalQuote) throw new Error("Missing validated Stoa Pay quote.");
    await confirm(`LIVE STOA-PAY ${amount} USDG`, `Ready to submit Stoa's direct USDG transfer of ${amount} to ${payTo}. This is not gasless: the payer must have ETH for gas. The payment cannot be reversed.`);
  }

  logStep("Checking the seller's unpaid response before sending a transaction.");
  const unpaid = await stoa.callService(endpoint.toString());
  if (unpaid.status !== 402) throw new Error(`Expected HTTP 402 without X-Stoa-Pay, received ${unpaid.status}: ${JSON.stringify(unpaid.body)}`);

  if (options.method === "gasless") {
    if (!signed || !config.relayerPrivateKey) throw new Error("Missing gasless authorization or relayer key.");
    logStep("Submitting the payer's signed authorization from the separate relayer.");
    receipt = await submitAuthorization(signed, config.rpcUrl, config.relayerPrivateKey);
  } else {
    if (!normalQuote) throw new Error("Missing Stoa Pay quote.");
    logStep("Submitting Stoa's unsigned direct USDG transaction from the payer wallet.");
    receipt = await submitStoaPayTransaction(normalQuote, config.rpcUrl, config.privateKey, asset, payer.address, payTo, minimumPrice);
  }
  logStep(`Confirmed in block ${receipt.blockNumber}; seller transfer event verified${receipt.authorizationUsed ? " with AuthorizationUsed" : ""}.`);

  logStep("Calling the paid service with the Stoa payment header.");
  const serviceResult = await stoa.callService(endpoint.toString(), paymentHeader);
  const paymentVerification = await stoa.verifyPayment(service.id, paymentHeader, false);
  let replayResult: ServiceCallResult | null = null;
  let replayVerification: PaymentVerification | null = null;
  let replayPassed = false;
  if (serviceResult.status === 200) {
    replayResult = await stoa.callService(endpoint.toString(), paymentHeader);
    replayVerification = await stoa.verifyPayment(service.id, paymentHeader, true);
    try {
      assertReplayRejected(replayResult.status, replayVerification);
      replayPassed = true;
      logStep("Replay protection verified: second service call returned HTTP 409 and Stoa reports used=true, accept=false.");
    } catch (error) {
      logStep(`Replay check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const proof: Record<string, unknown> = {
    createdAt: new Date().toISOString(),
    paymentMethod: options.method,
    serviceId: service.id,
    serviceName: service.name,
    endpoint: endpoint.toString(),
    priceBaseUnits: minimumPrice.toString(),
    authorizedValueBaseUnits: requestedValue.toString(),
    asset,
    payer: payer.address,
    payTo,
    nonce: options.method === "gasless" ? x402.nonce : null,
    paymentHeader,
    txHash: receipt.txHash,
    blockNumber: receipt.blockNumber.toString(),
    gasUsed: receipt.gasUsed.toString(),
    transferAmountBaseUnits: receipt.transferAmount.toString(),
    transferVerified: receipt.transferVerified,
    authorizationUsed: receipt.authorizationUsed,
    noHeaderResponse: callSummary(unpaid),
    serviceResponse: callSummary(serviceResult),
    stoaVerification: paymentVerification,
    replayResponse: replayResult ? callSummary(replayResult) : null,
    replayVerification,
    replayPassed,
    negativeTests: null,
    explorer: `https://robinhoodchain.blockscout.com/tx/${receipt.txHash}`,
  };
  await mkdir("examples/live-proof", { recursive: true });
  const proofPath = `examples/live-proof/${receipt.txHash.toLowerCase()}.json`;
  await writeFile(proofPath, `${JSON.stringify(proof, null, 2)}\n`, { flag: "wx" });
  logStep(`Public-safe proof saved to ${proofPath}; no private key or signature was written.`);

  if (options.negativeTests) {
    try {
      logStep("Running explicitly opted-in negative protocol checks.");
      proof.negativeTests = await runNegativeTests(stoa, config, service, payer.address);
      await writeFile(proofPath, `${JSON.stringify(proof, null, 2)}\n`);
    } catch (error) {
      proof.negativeTestError = error instanceof Error ? error.message : String(error);
      await writeFile(proofPath, `${JSON.stringify(proof, null, 2)}\n`);
      throw error;
    }
  }

  if (serviceResult.status !== 200) throw new Error(`Payment was mined, but the service returned HTTP ${serviceResult.status}; see ${proofPath}.`);
  if (!paymentVerification.paid) throw new Error(`The service returned HTTP 200 but Stoa verify says unpaid; see ${proofPath}.`);
  if (!replayPassed) throw new Error(`Payment succeeded but replay protection was not proven; see ${proofPath}.`);
  if (options.negativeTests && proof.negativeTests) {
    const negative = proof.negativeTests as { underpayment: { rejectedAsUnderpaid: boolean }; expiredAuthorization: { rejected: boolean } };
    if (!negative.underpayment.rejectedAsUnderpaid || !negative.expiredAuthorization.rejected) {
      throw new Error(`A negative test did not produce the expected rejection; see ${proofPath}.`);
    }
  }
}
