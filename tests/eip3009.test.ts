import { describe, expect, it } from "vitest";
import { getAddress, type Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { buildAuth, buildPaymentHeader, signAuth, verifyAuthSignature } from "../src/eip3009.js";
import type { X402Requirement } from "../src/types.js";

const requirement: X402Requirement = {
  x402Version: 1,
  scheme: "exact",
  network: "eip155:4663",
  asset: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
  payTo: "0x198c5C93259BEacd55862B8bEA0474a78441f995",
  maxAmountRequired: "10000",
  maxTimeoutSeconds: 3600,
  nonce: `0x${"ab".repeat(32)}` as `0x${string}`,
  sign: {
    domain: {
      name: "Global Dollar",
      version: "1",
      chainId: 4663,
      verifyingContract: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: "<payer>",
      to: "0x198c5C93259BEacd55862B8bEA0474a78441f995",
      value: "10000",
      validAfter: "0",
      validBefore: "<unix time, at most 1 hour ahead>",
      nonce: `0x${"ab".repeat(32)}` as `0x${string}`,
    },
  },
  header: { "X-Stoa-Pay": "stoa3009:ed1bd215:abcdef0123456789:126740653:<payer address>" },
};

describe("EIP-3009 authorization", () => {
  it("uses the live x402 nonce and the exact domain, then recovers the payer", async () => {
    const key = generatePrivateKey();
    const account = privateKeyToAccount(key);
    const auth = buildAuth(requirement, account.address, undefined, 1_800_000_000);
    const signed = await signAuth(auth, key);

    expect(auth.message.nonce).toBe(requirement.nonce);
    expect(auth.domain).toEqual(requirement.sign.domain);
    expect(auth.message.validAfter).toBe(0n);
    expect(auth.message.validBefore).toBe(1_800_003_600n);
    expect(await verifyAuthSignature(signed, account.address)).toBe(true);
  });

  it("rejects tampering with value, nonce, and validBefore during recovery", async () => {
    const key = generatePrivateKey();
    const account = privateKeyToAccount(key);
    const signed = await signAuth(buildAuth(requirement, account.address, undefined, 1_800_000_000), key);

    expect(await verifyAuthSignature({ ...signed, message: { ...signed.message, value: signed.message.value + 1n } }, account.address)).toBe(false);
    expect(await verifyAuthSignature({ ...signed, message: { ...signed.message, nonce: `0x${"cd".repeat(32)}` as `0x${string}` } }, account.address)).toBe(false);
    expect(await verifyAuthSignature({ ...signed, message: { ...signed.message, validBefore: signed.message.validBefore + 1n } }, account.address)).toBe(false);
  });

  it("uses a deadline no later than the x402 timeout or one hour", () => {
    const payer = getAddress("0x0000000000000000000000000000000000000001") as Address;
    const auth = buildAuth({ ...requirement, maxTimeoutSeconds: 90 }, payer, undefined, 1_800_000_000);
    expect(auth.message.validBefore).toBe(1_800_000_090n);
  });

  it("builds the payment header from Stoa's exact template", () => {
    const payer = getAddress("0x0000000000000000000000000000000000000001");
    expect(buildPaymentHeader(requirement, "ed1bd215", payer)).toBe(
      `stoa3009:ed1bd215:abcdef0123456789:126740653:${payer}`,
    );
  });
});
