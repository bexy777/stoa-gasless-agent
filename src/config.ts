import "dotenv/config";
import { isAddress, type Address, type Hex } from "viem";

export interface RuntimeConfig {
  rpcUrl: string;
  privateKey: Hex;
  relayerPrivateKey?: Hex;
  serviceId: string;
  chainId: 4663;
  tokenAddress?: Address;
}

function required(name: string, value: string | undefined): string {
  const cleaned = value?.trim();
  if (!cleaned) throw new Error(`Missing ${name}. Set it in your local .env file.`);
  return cleaned;
}

function privateKey(name: string, value: string | undefined, optional = false): Hex | undefined {
  const cleaned = value?.trim();
  if (!cleaned && optional) return undefined;
  if (!cleaned || !/^0x[0-9a-fA-F]{64}$/.test(cleaned)) {
    throw new Error(`${name} must be a 32-byte 0x-prefixed private key in your local .env file.`);
  }
  return cleaned as Hex;
}

export function loadConfig(serviceOverride?: string): RuntimeConfig {
  const rpcUrl = required("RPC_URL", process.env.RPC_URL);
  let parsedRpc: URL;
  try {
    parsedRpc = new URL(rpcUrl);
  } catch {
    throw new Error("RPC_URL must be a valid HTTP(S) URL.");
  }
  if (parsedRpc.protocol !== "https:" && parsedRpc.protocol !== "http:") {
    throw new Error("RPC_URL must use HTTP or HTTPS.");
  }

  const chainIdText = process.env.CHAIN_ID?.trim() || "4663";
  if (!/^\d+$/.test(chainIdText) || Number(chainIdText) !== 4663) {
    throw new Error(`CHAIN_ID must be 4663 for Robinhood Chain (received ${chainIdText}).`);
  }

  const tokenText = process.env.TOKEN_ADDRESS?.trim();
  if (tokenText && !isAddress(tokenText)) {
    throw new Error("TOKEN_ADDRESS must be a valid Robinhood Chain token address.");
  }

  return {
    rpcUrl,
    privateKey: privateKey("PRIVATE_KEY", process.env.PRIVATE_KEY)!,
    relayerPrivateKey: privateKey("RELAYER_PRIVATE_KEY", process.env.RELAYER_PRIVATE_KEY, true),
    serviceId: serviceOverride?.trim() || process.env.SERVICE_ID?.trim() || "example",
    chainId: 4663,
    ...(tokenText ? { tokenAddress: tokenText as Address } : {}),
  };
}
