import { describe, expect, it } from "vitest";
import { parse402, parse402Body } from "../src/stoa.js";
import type { PaymentVerification } from "../src/types.js";
import { assertReplayRejected } from "../src/pay.js";

const x402 = {
  x402Version: 1,
  scheme: "exact",
  network: "eip155:4663",
  asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  payTo: "0x198c5C93259BEacd55862B8bEA0474a78441f995",
  maxAmountRequired: "10000",
  nonce: `0x${"ab".repeat(32)}`,
  sign: {
    domain: { name: "Global Dollar", version: "1", chainId: 4663, verifyingContract: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" },
    message: { from: "<payer>", to: "0x198c5C93259BEacd55862B8bEA0474a78441f995", value: "10000", validAfter: "0", validBefore: "<time>", nonce: `0x${"ab".repeat(32)}` },
  },
  header: { "X-Stoa-Pay": "stoa3009:ed1bd215:abcdef0123456789:126740653:<payer address>" },
};

describe("Stoa protocol parsing", () => {
  it("parses an x402 requirement from a live-style HTTP 402 accepts array", async () => {
    const response = new Response(JSON.stringify({ error: "payment required", accepts: [x402] }), { status: 402 });
    expect((await parse402(response))?.nonce).toBe(x402.nonce);
  });

  it("parses the direct x402 field and rejects malformed responses", () => {
    expect(parse402Body({ x402 })?.network).toBe("eip155:4663");
    expect(parse402Body({ accepts: [] })).toBeNull();
  });

  it("requires a 409 replay response and a consumed, paid verification", () => {
    const replay: PaymentVerification = { paid: true, used: true, accept: false };
    expect(assertReplayRejected(409, replay)).toBe(true);
    expect(() => assertReplayRejected(200, replay)).toThrow(/replay/i);
    expect(() => assertReplayRejected(409, { paid: true, used: false, accept: true })).toThrow(/replay/i);
  });
});
