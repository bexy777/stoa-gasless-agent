import type { Address, Hex } from "viem";

export interface ServiceListing {
  id: string;
  name: string;
  summary: string;
  category: string;
  endpoint: string;
  docs?: string;
  price: string;
  calls?: number;
  active: boolean;
  wallet: Address;
}

export interface Eip712Domain {
  name: string;
  version: string;
  chainId: number;
  verifyingContract: Address;
}

export interface AuthorizationMessageTemplate {
  from: string;
  to: Address;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: Hex;
}

export interface X402Requirement {
  x402Version: number;
  scheme: string;
  network: string;
  asset: Address;
  payTo: Address;
  maxAmountRequired: string;
  resource?: string;
  maxTimeoutSeconds?: number;
  deadline?: number | string;
  extra?: Record<string, unknown>;
  nonce: Hex;
  sign: {
    domain: Eip712Domain;
    primaryType: "TransferWithAuthorization";
    message: AuthorizationMessageTemplate;
  };
  header: { "X-Stoa-Pay": string };
}

export interface StoaCallService {
  id: string;
  name: string;
  endpoint: string;
  price: string;
  wallet: Address;
}

export interface StoaPayQuote {
  transfer?: boolean;
  tx: { to: Address; chainId: number; value: string; data: Hex };
  payment: { amount: string; to: Address; get: Address; minOut: string };
  approval?: unknown;
}

export interface StoaCallResponse {
  service: StoaCallService;
  pay?: {
    link: string;
    amount: string;
    token: string;
    to: Address;
    id: string;
    block: number;
  };
  x402: X402Requirement;
}

export interface PaymentVerification {
  paid: boolean;
  service?: string;
  payment?: {
    id?: string;
    method?: string;
    from?: Address;
    amount?: string;
    tx?: Hex | null;
  };
  used?: boolean;
  accept?: boolean;
  why?: string;
}

export interface AuthorizationMessage {
  from: Address;
  to: Address;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}

export interface AuthorizationData {
  domain: Eip712Domain;
  primaryType: "TransferWithAuthorization";
  message: AuthorizationMessage;
}

export interface SignedAuthorization extends AuthorizationData {
  signature: Hex;
  v: number;
  r: Hex;
  s: Hex;
}

export interface ServiceCallResult {
  status: number;
  body: unknown;
  headers: Record<string, string>;
}
