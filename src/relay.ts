import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  decodeFunctionData,
  http,
  parseAbi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { SignedAuthorization, StoaPayQuote } from "./types.js";
import { robinhoodChain, USDG_ABI } from "./network.js";

export interface RelayReceipt {
  txHash: Hex;
  blockNumber: bigint;
  gasUsed: bigint;
  status: "success";
  transferAmount: bigint;
  transferVerified: boolean;
  authorizationUsed: boolean;
}

const TRANSFER_ABI = parseAbi(["function transfer(address to,uint256 value)"]);

export function validateStoaPayQuote(quote: StoaPayQuote, asset: Address, payTo: Address, minValue: bigint): void {
  if (quote.transfer !== true || quote.approval) {
    throw new Error("The Stoa Pay fallback only submits a direct USDG transfer; quotes requiring a swap or approval are refused.");
  }
  if (quote.tx.chainId !== 4663) throw new Error(`Stoa Pay quote chain ID must be 4663, got ${quote.tx.chainId}.`);
  if (quote.tx.to.toLowerCase() !== asset.toLowerCase()
    || quote.payment.to.toLowerCase() !== payTo.toLowerCase()
    || quote.payment.get.toLowerCase() !== asset.toLowerCase()
    || BigInt(quote.payment.amount) < minValue
    || BigInt(quote.payment.minOut) < minValue
    || BigInt(quote.tx.value) !== 0n
    || quote.tx.data.length < 138) {
    throw new Error("Stoa Pay transaction does not match the live USDG service payment terms.");
  }
  const transferCallData = quote.tx.data.slice(0, 138) as Hex;
  const decoded = decodeFunctionData({ abi: TRANSFER_ABI, data: transferCallData });
  if (decoded.functionName !== "transfer"
    || decoded.args[0].toLowerCase() !== payTo.toLowerCase()
    || decoded.args[1] < minValue) {
    throw new Error("Stoa Pay calldata is not an exact-or-greater USDG transfer to the listed seller.");
  }
}

function findTransfer(receiptLogs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[], asset: Address, payer: Address, payTo: Address, minValue: bigint): bigint | null {
  for (const log of receiptLogs) {
    if (log.address.toLowerCase() !== asset.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({ abi: USDG_ABI, data: log.data, topics: [...log.topics] as [Hex, ...Hex[]], strict: false });
      if (decoded.eventName !== "Transfer") continue;
      const args = decoded.args as { from: Address; to: Address; value: bigint };
      if (args.from.toLowerCase() === payer.toLowerCase()
        && args.to.toLowerCase() === payTo.toLowerCase()
        && args.value >= minValue) return args.value;
    } catch {
      continue;
    }
  }
  return null;
}

export async function submitAuthorization(
  signed: SignedAuthorization,
  rpcUrl: string,
  relayerPrivateKey: Hex,
): Promise<RelayReceipt> {
  const relayer = privateKeyToAccount(relayerPrivateKey);
  if (relayer.address.toLowerCase() === signed.message.from.toLowerCase()) {
    throw new Error("Gasless mode requires a relayer address distinct from the payer.");
  }
  const publicClient = createPublicClient({ chain: robinhoodChain, transport: http(rpcUrl) });
  const actualChainId = await publicClient.getChainId();
  if (actualChainId !== signed.domain.chainId) {
    throw new Error(`RPC chain ID mismatch: expected ${signed.domain.chainId}, received ${actualChainId}.`);
  }
  const walletClient = createWalletClient({ account: relayer, chain: robinhoodChain, transport: http(rpcUrl) });
  const txHash = await walletClient.writeContract({
    address: signed.domain.verifyingContract,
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
  console.log(`[${new Date().toISOString()}] Relayer submitted ${txHash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, pollingInterval: 150 });
  if (receipt.status !== "success") throw new Error(`Relayer transaction reverted: ${txHash}`);

  const transferAmount = findTransfer(receipt.logs, signed.domain.verifyingContract, signed.message.from, signed.message.to, signed.message.value);
  let authorizationUsed = false;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() !== signed.domain.verifyingContract.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({ abi: USDG_ABI, data: log.data, topics: [...log.topics] as [Hex, ...Hex[]], strict: false });
      if (decoded.eventName !== "AuthorizationUsed") continue;
      const args = decoded.args as { authorizer: Address; nonce: Hex };
      if (args.authorizer.toLowerCase() === signed.message.from.toLowerCase()
        && args.nonce.toLowerCase() === signed.message.nonce.toLowerCase()) authorizationUsed = true;
    } catch {
      continue;
    }
  }
  if (transferAmount === null || !authorizationUsed) {
    throw new Error(`Transaction ${txHash} succeeded but did not contain the expected USDG Transfer and AuthorizationUsed events.`);
  }
  return {
    txHash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed,
    status: "success",
    transferAmount,
    transferVerified: true,
    authorizationUsed: true,
  };
}

export async function submitStoaPayTransaction(
  quote: StoaPayQuote,
  rpcUrl: string,
  payerPrivateKey: Hex,
  asset: Address,
  payer: Address,
  payTo: Address,
  minValue: bigint,
): Promise<RelayReceipt> {
  validateStoaPayQuote(quote, asset, payTo, minValue);
  const payerAccount = privateKeyToAccount(payerPrivateKey);
  if (payerAccount.address.toLowerCase() !== payer.toLowerCase()) throw new Error("The payer key does not match the Stoa Pay quote payer.");
  const publicClient = createPublicClient({ chain: robinhoodChain, transport: http(rpcUrl) });
  const actualChainId = await publicClient.getChainId();
  if (actualChainId !== 4663) throw new Error(`RPC chain ID mismatch: expected 4663, received ${actualChainId}.`);
  const walletClient = createWalletClient({ account: payerAccount, chain: robinhoodChain, transport: http(rpcUrl) });
  const txHash = await walletClient.sendTransaction({
    to: quote.tx.to,
    data: quote.tx.data,
    value: BigInt(quote.tx.value),
  });
  console.log(`[${new Date().toISOString()}] Payer submitted non-gasless Stoa Pay transaction ${txHash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash, pollingInterval: 150 });
  if (receipt.status !== "success") throw new Error(`Stoa Pay transaction reverted: ${txHash}`);
  const transferAmount = findTransfer(receipt.logs, asset, payer, payTo, minValue);
  if (transferAmount === null) throw new Error(`Stoa Pay transaction ${txHash} did not contain a USDG transfer for the requested amount.`);
  return {
    txHash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed,
    status: "success",
    transferAmount,
    transferVerified: true,
    authorizationUsed: false,
  };
}
