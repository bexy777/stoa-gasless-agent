import {
  encodeFunctionData,
  getAddress,
  parseSignature,
  recoverTypedDataAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { AuthorizationData, AuthorizationMessage, Eip712Domain, SignedAuthorization, X402Requirement } from "./types.js";
import { USDG_ABI } from "./network.js";

export const EIP3009_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

function timestamp(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

function validateRequirement(x402: X402Requirement): { domain: Eip712Domain; price: bigint } {
  if (x402.x402Version !== 1 || x402.scheme !== "exact" || x402.sign?.primaryType !== "TransferWithAuthorization") {
    throw new Error("Unsupported x402 version, payment scheme, or authorization type.");
  }
  if (x402.network !== "eip155:4663") throw new Error(`Unsupported x402 network: ${x402.network}`);
  if (!/^0x[0-9a-fA-F]{40}$/.test(x402.asset) || !/^0x[0-9a-fA-F]{40}$/.test(x402.payTo)) {
    throw new Error("The x402 asset or payTo value is not an EVM address.");
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(x402.nonce)) throw new Error("The x402 nonce must be exactly 32 bytes.");
  const price = BigInt(x402.maxAmountRequired);
  if (price <= 0n) throw new Error("The x402 required amount must be positive.");
  const domain = x402.sign?.domain;
  if (!domain || domain.name !== "Global Dollar" || domain.version !== "1" || domain.chainId !== 4663) {
    throw new Error("The x402 EIP-712 domain does not match Robinhood Chain USDG.");
  }
  if (getAddress(domain.verifyingContract) !== getAddress(x402.asset)) {
    throw new Error("The EIP-712 verifying contract does not match the x402 asset.");
  }
  if (getAddress(x402.sign.message.to) !== getAddress(x402.payTo)) {
    throw new Error("The EIP-712 recipient does not match x402.payTo.");
  }
  if (BigInt(x402.sign.message.value) !== price) {
    throw new Error("The EIP-712 amount template does not match maxAmountRequired.");
  }
  if (x402.sign.message.nonce.toLowerCase() !== x402.nonce.toLowerCase()) {
    throw new Error("The EIP-712 nonce template differs from the x402 nonce.");
  }
  if (x402.sign.message.validAfter !== "0") {
    throw new Error("The EIP-712 validAfter template must be zero for Stoa USDG authorizations.");
  }
  return { domain, price };
}

export function buildAuth(
  x402: X402Requirement,
  from: Address,
  value?: bigint,
  nowSeconds = Math.floor(Date.now() / 1_000),
): AuthorizationData {
  const { domain, price } = validateRequirement(x402);
  const amount = value ?? price;
  if (amount < price) throw new Error(`Authorization value ${amount} is below the required ${price}.`);
  const requestedTimeout = x402.maxTimeoutSeconds ?? 3_600;
  if (!Number.isSafeInteger(requestedTimeout) || requestedTimeout <= 0) {
    throw new Error("The x402 authorization timeout must be a positive integer number of seconds.");
  }
  const maxTimeout = Math.min(3_600, requestedTimeout);
  const explicitDeadline = timestamp(x402.deadline) ?? timestamp(x402.sign.message.validBefore);
  const validBefore = Math.min(
    nowSeconds + maxTimeout,
    explicitDeadline ?? Number.MAX_SAFE_INTEGER,
  );
  if (validBefore <= nowSeconds || validBefore > nowSeconds + 3_600) {
    throw new Error("The authorization deadline must be in the future and no more than one hour away.");
  }
  const message: AuthorizationMessage = {
    from: getAddress(from),
    to: getAddress(x402.payTo),
    value: amount,
    validAfter: 0n,
    validBefore: BigInt(validBefore),
    nonce: x402.nonce,
  };
  return { domain, primaryType: "TransferWithAuthorization", message };
}

export async function signAuth(auth: AuthorizationData, privateKey: Hex): Promise<SignedAuthorization> {
  const account = privateKeyToAccount(privateKey);
  if (account.address.toLowerCase() !== auth.message.from.toLowerCase()) {
    throw new Error("The private key does not belong to the authorization payer.");
  }
  const signature = await account.signTypedData({
    domain: auth.domain,
    types: EIP3009_TYPES,
    primaryType: "TransferWithAuthorization",
    message: auth.message,
  });
  const parts = parseSignature(signature);
  if (parts.v === undefined) throw new Error("Could not split the EIP-712 signature.");
  const signed: SignedAuthorization = {
    ...auth,
    signature,
    v: Number(parts.v),
    r: parts.r,
    s: parts.s,
  };
  if (!(await verifyAuthSignature(signed, auth.message.from))) {
    throw new Error("The generated signature did not recover to the payer address.");
  }
  return signed;
}

export async function verifyAuthSignature(
  auth: AuthorizationData,
  signature: Hex,
  expectedFrom = auth.message.from,
): Promise<boolean>;
export async function verifyAuthSignature(
  auth: SignedAuthorization,
  expectedFrom?: Address,
): Promise<boolean>;
export async function verifyAuthSignature(
  auth: AuthorizationData | SignedAuthorization,
  signatureOrExpected?: Hex | Address,
  expectedFrom?: Address,
): Promise<boolean> {
  const signature = "signature" in auth
    ? auth.signature
    : signatureOrExpected as Hex | undefined;
  const expected = ("signature" in auth
    ? signatureOrExpected as Address | undefined
    : expectedFrom) ?? auth.message.from;
  if (!signature) return false;
  try {
    const recovered = await recoverTypedDataAddress({
      domain: auth.domain,
      types: EIP3009_TYPES,
      primaryType: "TransferWithAuthorization",
      message: auth.message,
      signature,
    });
    return recovered.toLowerCase() === expected.toLowerCase();
  } catch {
    return false;
  }
}

export function encodeTransferWithAuthorization(signed: SignedAuthorization): Hex {
  return encodeFunctionData({
    abi: USDG_ABI,
    functionName: "transferWithAuthorization",
    args: [
      signed.message.from,
      signed.message.to,
      signed.message.value,
      signed.message.validAfter,
      signed.message.validBefore,
      signed.message.nonce,
      signed.v,
      signed.r,
      signed.s,
    ],
  });
}

export function buildPaymentHeader(x402: X402Requirement, serviceId: string, payer: Address): string {
  const template = x402.header?.["X-Stoa-Pay"];
  if (typeof template !== "string" || !template.startsWith(`stoa3009:${serviceId}:`)) {
    throw new Error("Stoa did not provide a matching gasless X-Stoa-Pay template.");
  }
  if (template.split("<payer address>").length !== 2) {
    throw new Error("The Stoa X-Stoa-Pay template must contain one payer-address placeholder.");
  }
  return template.replace("<payer address>", getAddress(payer));
}
