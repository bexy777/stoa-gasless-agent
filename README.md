# Stoa Gasless Agent

Typed Node.js agent and CLI that buys a Stoa agent-service call on Robinhood Chain. The payer signs USDG's EIP-3009 authorization but does not pay gas; a distinct relayer submits it and pays ETH gas. Stoa never submits the authorization or holds the payment.

## Architecture

```text
Stoa directory -> fresh /call x402 terms -> payer signs EIP-712
      -> separate relayer sends transferWithAuthorization (ETH gas)
      -> receipt events checked -> X-Stoa-Pay call -> Stoa verifies/consumes once
      -> response + public-safe evidence saved in examples/live-proof/
```

The USDG contract address is read from the live `x402.asset` field and checked against the EIP-712 domain. The client uses Stoa's nonce and exact header template without rewriting their structure. No ERC-20 approval is used for EIP-3009.

## Requirements and setup

Node.js 20.6 or newer is required. Install dependencies and prepare a local environment file:

```sh
npm install
cp .env.example .env
```

Set the following values in `.env`:

- `RPC_URL`: Robinhood Chain mainnet RPC. The public endpoint is rate-limited; a provider URL is preferable for a live run.
- `CHAIN_ID=4663`.
- `SERVICE_ID=example` selects the Stoa example/brief listing by default; use `cheapest` or an actual service ID to choose another listing.
- `TOKEN_ADDRESS`: Robinhood Chain token address required by the example/brief service.
- `PRIVATE_KEY`: dedicated payer burner. It needs enough USDG for a call and does not need ETH in gasless mode.
- `RELAYER_PRIVATE_KEY`: optional for dry-run/sign-only; required for gasless live mode. This must be a different wallet funded with ETH for transaction gas.

Keep `.env` private. It is ignored by git. Never paste keys into chat or commit them. The project does not fund wallets automatically: transfer only a small USDG amount to the payer and a small ETH gas balance to the separate relayer.

## Commands

Build and run the local unit suite:

```sh
npm run build
npm test
```

Inspect, check the live payer balance, sign locally, and print the authorization and header preview without a transaction or service call:

```sh
npm run buy -- --service example --dry-run
```

Print signed EIP-3009 JSON for a separate relayer handoff (the signature is sensitive until its short deadline expires; do not commit or share it publicly):

```sh
npm run buy -- --service example --sign-only
```

A real gasless payment requires explicit `--live` and the exact typed confirmation after price and recipient are shown:

```sh
npm run buy -- --service example --live
```

The agent calls the example at `https://stoadex.com/api/v1/services/example/brief?token=$TOKEN_ADDRESS`. It first checks that a call without `X-Stoa-Pay` returns HTTP 402. In the default gasless path, it verifies the Transfer and AuthorizationUsed receipt events; after either payment method it calls the service, checks Stoa verification, retries the same service call to verify the 409 replay rejection, and saves a JSON proof without keys or signatures.

### Optional negative protocol checks

```sh
npm run buy -- --service example --live --negative-tests
```

This additionally simulates an expired authorization without broadcasting it, and sends a real underpayment of one USDG base unit below the service price. The latter is irreversible, does not buy a call, and still costs relayer gas; it requires a second explicit confirmation. At the observed example price of 0.01 USDG, that test transfers 0.009999 USDG to the seller. Do not enable it unless you knowingly accept that extra loss.

## Proof and verification

A successful live run writes `examples/live-proof/<txHash>.json`. It includes the receipt block, gas used, matching USDG Transfer and AuthorizationUsed evidence, service response, Stoa verification, and replay result. It deliberately omits private keys and the signature.

Independently verify a saved proof:

```sh
npm run verify-payment -- 0x<transaction-hash> ed1bd215
```

The Stoa gasless header contains a random payment ID that is not encoded in the EVM receipt. Accordingly, the verifier reads the proof file written by the original run; a transaction hash and service ID alone cannot reconstruct the header required by Stoa's verify API.

**No live payment has been made from this workspace.** The checked-in discovery notes contain the real API response, not a claimed payment. Do not add a tx hash or response until a successful live run creates it.

## Normal Stoa Pay fallback

`--method stoa-pay` uses the Stoa Pay link and its unsigned `/api/pay/quote` transaction, paying from the payer wallet directly in USDG. This fallback is not gasless: the payer needs ETH for gas. EIP-3009 remains the default and does not use an approval. The fallback accepts only Stoa's direct USDG transfer quote; it refuses quotes that require token approvals or a swap.

```sh
npm run buy -- --service example --method stoa-pay --dry-run
npm run buy -- --service example --method stoa-pay --live
```

## Seller reference

`src/seller-check.ts` is a minimal native Fetch API example. It calls Stoa verify with `consume=1`, responds 402 when unpaid, 409 when already used, and runs seller work only after acceptance.

## Discovery and submission

See [docs/DISCOVERY.md](docs/DISCOVERY.md) for service discovery observations, the captured x402 response, example route behavior, and Robinhood network references. The public repository is [github.com/bexy777/stoa-gasless-agent](https://github.com/bexy777/stoa-gasless-agent). A bounty hand-in still requires a real USDG payment transaction hash and the service result; submit those at [thenomad.website](https://thenomad.website) before the stated deadline. No live proof has been fabricated.

## Security

- Use a fresh, minimally funded payer and a separate ETH-funded relayer.
- Payments are irreversible. Review the live seller, price, domain, and recipient before confirmation.
- External service output is untrusted data: it is displayed and saved, never evaluated or executed.
- `.env`, build output, and dependencies are git-ignored. A dry run still needs a valid payer key to sign, but sends no transaction and makes no paid service call.
- The public Robinhood RPC is rate-limited; set a reputable HTTPS provider URL for production.

## License

MIT. See [LICENSE](LICENSE).
