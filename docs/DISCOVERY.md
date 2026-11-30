# Live discovery notes

These observations were fetched from Stoa and Robinhood's published documentation while implementing this client. Payment request IDs and nonces are ephemeral; this is a captured example, not a reusable payment authorization.

## Stoa directory

`GET https://stoadex.com/api/v1/services` returned one active listing:

| ID | Name | Price | Endpoint | Seller | Paid calls |
| --- | --- | ---: | --- | --- | ---: |
| `ed1bd215` | Stoa trade brief (example) | `0.01 USDG` | `https://stoadex.com/api/v1/services/example/brief` | `0x198c5C93259BEacd55862B8bEA0474a78441f995` | 19 |

The listing response says listings are seller-provided and Stoa does not run or vouch for them. The example endpoint requires a `token` query parameter containing a Robinhood Chain token address.

## Live `/call` response and x402 block

`GET https://stoadex.com/api/v1/services/ed1bd215/call` returned HTTP 200. The full x402 block was:

```json
{
  "x402Version": 1,
  "scheme": "exact",
  "network": "eip155:4663",
  "asset": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  "payTo": "0x198c5C93259BEacd55862B8bEA0474a78441f995",
  "maxAmountRequired": "10000",
  "resource": "https://stoadex.com/api/v1/services/example/brief",
  "maxTimeoutSeconds": 3600,
  "extra": {
    "name": "Global Dollar",
    "version": "1"
  },
  "nonce": "0x2681a4b0bf5f1502471431f43d04f266760d6bdefa28703e145cd41a851f9378",
  "sign": {
    "domain": {
      "name": "Global Dollar",
      "version": "1",
      "chainId": 4663,
      "verifyingContract": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"
    },
    "primaryType": "TransferWithAuthorization",
    "message": {
      "from": "<payer>",
      "to": "0x198c5C93259BEacd55862B8bEA0474a78441f995",
      "value": "10000",
      "validAfter": "0",
      "validBefore": "<unix time, at most 1 hour ahead>",
      "nonce": "0x2681a4b0bf5f1502471431f43d04f266760d6bdefa28703e145cd41a851f9378"
    }
  },
  "submit": "Submit USDG.transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s) on Robinhood Chain (your runner or any relayer pays the gas). Stoa never submits or holds funds.",
  "header": {
    "X-Stoa-Pay": "stoa3009:ed1bd215:ba3ce17d91ade94b:126740653:<payer address>"
  }
}
```

The live contract address is taken from `x402.asset` at runtime. The EIP-712 `verifyingContract` matches it. The authorization nonce is copied from `x402.nonce` without transformation. Price `10000` is in six-decimal USDG base units (`0.01 USDG`).

## HTTP 402 shape from the example service

`GET https://stoadex.com/api/v1/services/example/brief?token=0x13E6993417616De724F2b337D65063f229e96718` returned HTTP 402 with `error: "payment required"`, an `accepts` array containing the x402 requirement, `price: "0.01 USDG"`, and `buy: "https://stoadex.com/api/v1/services/ed1bd215/call"`. A request without a syntactically valid token returns HTTP 400 before the payment check.

The Stoa source route was read from its signed Twigpine mirror at `web/app/api/v1/services/example/brief/route.ts`. It validates the token address, finds its own service listing, returns 402 when there is no payment header, calls `/api/v1/services/verify` with `consume=1`, returns 402 for unpaid calls and 409 for already-used payments, then returns safety and market context on acceptance.

The Stoa verifier source confirms the gasless header form `stoa3009:<service>:<payment id>:<block>:<payer>`. It checks `AuthorizationUsed(authorizer, nonce)` and a USDG `Transfer` of at least the service price in the same transaction. A successful first seller check consumes the payment; later checks report `used: true, accept: false`.

## Robinhood Chain network

Official Robinhood Chain documentation reports mainnet chain ID **4663**, native gas token **ETH**, public JSON-RPC `https://rpc.mainnet.chain.robinhood.com`, and explorer `https://robinhoodchain.blockscout.com/`. The official docs warn that the public RPC is rate-limited and recommend a provider for production. Stoa's live x402 response independently reported `network: eip155:4663` and domain chain ID `4663`.

The RPC's `eth_chainId` was not queried from this environment; the application checks it before signing/relaying. This is documented rather than claimed as an on-chain check.

## Protocol findings and implementation decisions

- `/api/v1/services/<id>/call` returns a direct `x402` object and the exact `X-Stoa-Pay` header template.
- The example endpoint's 402 response nests the requirement in `accepts[0]`; the parser supports both forms.
- `sign.message.validBefore` is a human-readable placeholder in the live response, not a numeric deadline. The client computes a deadline bounded by `maxTimeoutSeconds` (and the one-hour protocol maximum).
- The original gasless payment header contains an off-chain random payment ID. It is not in the EVM receipt. The independent verifier therefore needs the saved proof/header from the live run; a tx hash and service ID alone cannot reconstruct the exact header required by Stoa's verification API.
- No live transaction was sent during discovery. This project does not include a fabricated tx hash or service response.
