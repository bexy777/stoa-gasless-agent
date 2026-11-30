import { describe, expect, it } from "vitest";
import { isAddress } from "viem";
import { parse402Body } from "../src/stoa.js";
import { buildAuth } from "../src/eip3009.js";
import type { X402Requirement } from "../src/types.js";

const liveShape: X402Requirement = {
  x402Version: 1,
  scheme: "exact",
  network: "eip155:4663",
  asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  payTo: "0x198c5C93259BEacd55862B8bEA0474a78441f995",
  maxAmountRequired: "10000",
  maxTimeoutSeconds: 3600,
  nonce: `0x${"ee".repeat(32)}` as `0x${string}`,
  sign: {
    domain: { name: "Global Dollar", version: "1", chainId: 4663, verifyingContract: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" },
    primaryType: "TransferWithAuthorization",
    message: { from: "<payer>", to: "0x198c5C93259BEacd55862B8bEA0474a78441f995", value: "10000", validAfter: "0", validBefore: "<unix time, at most 1 hour ahead>", nonce: `0x${"ee".repeat(32)}` as `0x${string}` },
  },
  header: { "X-Stoa-Pay": "stoa3009:ed1bd215:abcdef0123456789:126740653:<payer address>" },
};

describe("protocol input guards", () => {
  it("uses only the live x402 asset address as the verifying contract", () => {
    const auth = buildAuth(liveShape, "0x0000000000000000000000000000000000000001", undefined, 1_800_000_000);
    expect(auth.domain.verifyingContract).toBe(liveShape.asset);
    expect(isAddress(auth.domain.verifyingContract)).toBe(true);
  });

  it("refuses a value below the live service price", () => {
    expect(() => buildAuth(liveShape, "0x0000000000000000000000000000000000000001", 9_999n, 1_800_000_000)).toThrow(/below the required/i);
  });

  it("parses the nested HTTP 402 accepts shape", () => {
    expect(parse402Body({ accepts: [liveShape] })?.maxAmountRequired).toBe("10000");
  });

  it("rejects unsupported payment schemes and malformed authorization timeouts", () => {
    expect(() => buildAuth({ ...liveShape, scheme: "permit" }, "0x0000000000000000000000000000000000000001", undefined, 1_800_000_000)).toThrow(/unsupported x402/i);
    expect(() => buildAuth({ ...liveShape, maxTimeoutSeconds: Number.NaN }, "0x0000000000000000000000000000000000000001", undefined, 1_800_000_000)).toThrow(/timeout/i);
  });
});
