import "dotenv/config";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  createPublicClient,
  decodeEventLog,
  defineChain,
  formatUnits,
  http,
  parseAbi,
} from "viem";

const [txHash, serviceId, proofArg] = process.argv.slice(2);
if (!txHash || !serviceId || !/^0x[0-9a-fA-F]{64}$/.test(txHash)) {
  console.error("Usage: node scripts/verify-payment.mjs <txHash> <serviceId> [proof.json]");
  process.exit(1);
}
const rpcUrl = process.env.RPC_URL;
if (!rpcUrl) throw new Error("Set RPC_URL in .env.");
const proofPath = proofArg ?? resolve("examples/live-proof", `${txHash.toLowerCase()}.json`);
const proof = JSON.parse(await readFile(proofPath, "utf8"));
if (proof.serviceId !== serviceId || proof.txHash.toLowerCase() !== txHash.toLowerCase()) {
  throw new Error("Proof file service ID or transaction hash does not match the command.");
}
const gasless = proof.paymentMethod === "gasless";
if (!proof.asset || !proof.payer || !proof.payTo || (gasless && !proof.nonce) || !proof.paymentHeader) {
  throw new Error("Proof file is missing the original asset, payer, recipient, or payment header.");
}

const chain = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpcUrl] } },
});
const abi = parseAbi([
  "event Transfer(address indexed from,address indexed to,uint256 value)",
  "event AuthorizationUsed(address indexed authorizer,bytes32 indexed nonce)",
]);
const client = createPublicClient({ chain, transport: http(rpcUrl) });
const receipt = await client.getTransactionReceipt({ hash: txHash });
if (receipt.status !== "success") throw new Error(`Transaction did not succeed: ${receipt.status}`);
const expectedAsset = proof.asset.toLowerCase();
const expectedPayer = proof.payer.toLowerCase();
const expectedTo = proof.payTo.toLowerCase();
const expectedNonce = typeof proof.nonce === "string" ? proof.nonce.toLowerCase() : "";
const required = BigInt(proof.priceBaseUnits);
let transfer = 0n;
let authorizationUsed = false;
for (const log of receipt.logs) {
  if (log.address.toLowerCase() !== expectedAsset) continue;
  try {
    const event = decodeEventLog({ abi, data: log.data, topics: log.topics, strict: false });
    if (event.eventName === "Transfer"
      && event.args.from.toLowerCase() === expectedPayer
      && event.args.to.toLowerCase() === expectedTo
      && event.args.value >= required) transfer = event.args.value;
    if (gasless && event.eventName === "AuthorizationUsed"
      && event.args.authorizer.toLowerCase() === expectedPayer
      && event.args.nonce.toLowerCase() === expectedNonce) authorizationUsed = true;
  } catch {
    continue;
  }
}
if (transfer < required || (gasless && !authorizationUsed)) {
  throw new Error(gasless
    ? "Receipt lacks a USDG transfer to the seller for at least the price and matching AuthorizationUsed event."
    : "Receipt lacks a USDG transfer to the seller for at least the price.");
}

const verifyUrl = new URL("https://stoadex.com/api/v1/services/verify");
verifyUrl.search = new URLSearchParams({ service: serviceId, pay: proof.paymentHeader, consume: "0" }).toString();
const verified = await fetch(verifyUrl, { signal: AbortSignal.timeout(15_000) });
const body = await verified.json();
if (!verified.ok || body.paid !== true) throw new Error(`Stoa verify failed (${verified.status}): ${JSON.stringify(body)}`);
console.log(JSON.stringify({
  txHash,
  blockNumber: receipt.blockNumber.toString(),
  gasUsed: receipt.gasUsed.toString(),
  transferred: `${formatUnits(transfer, 6)} USDG`,
  paymentMethod: proof.paymentMethod,
  authorizationUsed,
  stoaPaid: body.paid,
  explorer: `https://robinhoodchain.blockscout.com/tx/${txHash}`,
}, null, 2));
