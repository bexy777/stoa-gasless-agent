import { loadConfig } from "./config.js";
import { runBuyer, type BuyOptions } from "./pay.js";

function usage(): void {
  console.log(`Stoa agent-service buyer — Robinhood Chain

Usage:
  npm run buy -- --service example --dry-run
  npm run buy -- --service example --sign-only
  npm run buy -- --service example --live
  npm run buy -- --service example --method stoa-pay --live

Options:
  --service <id|example|cheapest>  Pick a listed service (default: SERVICE_ID or example)
  --value <usdg>                   Gasless authorization amount; cannot be below the service price
  --method <gasless|stoa-pay>      Payment flow (default gasless; stoa-pay requires payer ETH)
  --dry-run                        Fetch, validate, check balance, sign/quote and print; no tx/service call
  --sign-only                      Print signed EIP-3009 JSON and stop; no tx/service call
  --live                           Submit after showing terms and receiving a typed confirmation
  --negative-tests                 Also test underpayment (irreversible) and expired authorization
  --help                           Show this help

Required local .env: RPC_URL, PRIVATE_KEY, CHAIN_ID=4663. SERVICE_ID defaults to example.
Gasless live mode also needs a distinct RELAYER_PRIVATE_KEY. The example service needs TOKEN_ADDRESS.`);
}

function parseArgs(argv: string[]): BuyOptions & { help: boolean } {
  const options: BuyOptions & { help: boolean } = {
    method: "gasless",
    dryRun: false,
    signOnly: false,
    live: false,
    negativeTests: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--sign-only") options.signOnly = true;
    else if (arg === "--live") options.live = true;
    else if (arg === "--negative-tests") options.negativeTests = true;
    else if (arg === "--service" || arg === "--value" || arg === "--method") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`Missing value after ${arg}.`);
      index += 1;
      if (arg === "--service") options.service = value;
      else if (arg === "--value") options.value = value;
      else if (value === "gasless" || value === "stoa-pay") options.method = value;
      else throw new Error("--method must be gasless or stoa-pay.");
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return usage();
  const selectedModes = Number(options.dryRun) + Number(options.signOnly) + Number(options.live);
  if (selectedModes !== 1) throw new Error("Choose exactly one of --dry-run, --sign-only, or --live.");
  if (options.negativeTests && !options.live) throw new Error("--negative-tests requires explicit --live mode.");
  if (options.negativeTests && options.method !== "gasless") throw new Error("--negative-tests requires --method gasless.");
  const config = loadConfig(options.service);
  await runBuyer(config, options);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\nFatal: ${message}`);
  process.exitCode = 1;
});
