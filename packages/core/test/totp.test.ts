import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  hotp,
  matchingStep,
  newRecoveryCodes,
  otpauthUri,
  totpStep,
} from "../src/auth/totp.ts";

const RFC_SECRET = new TextEncoder().encode("12345678901234567890");

describe("base32 (RFC 4648 section 10)", () => {
  const vectors: [string, string][] = [
    ["", ""],
    ["f", "MY"],
    ["fo", "MZXQ"],
    ["foo", "MZXW6"],
    ["foob", "MZXW6YQ"],
    ["fooba", "MZXW6YTB"],
    ["foobar", "MZXW6YTBOI"],
  ];
  it("encodes and decodes the test vectors", () => {
    for (const [plain, encoded] of vectors) {
      expect(base32Encode(new TextEncoder().encode(plain)), plain).toBe(encoded);
      expect(new TextDecoder().decode(base32Decode(encoded) ?? new Uint8Array()), encoded).toBe(plain);
    }
  });

  it("ignores case, spaces and padding, and refuses other characters", () => {
    expect(new TextDecoder().decode(base32Decode("mzxw 6ytb oi======") ?? new Uint8Array())).toBe("foobar");
    expect(base32Decode("MZXW1")).toBeNull();
  });
});

describe("HOTP (RFC 4226 appendix D)", () => {
  it("gives the test vectors for counters 0 to 9", async () => {
    const expected = [
      "755224",
      "287082",
      "359152",
      "969429",
      "338314",
      "254676",
      "287922",
      "162583",
      "399871",
      "520489",
    ];
    expect(await Promise.all(expected.map((_, i) => hotp(RFC_SECRET, i)))).toEqual(expected);
  });
});

describe("TOTP (RFC 6238 appendix B, SHA-1)", () => {
  it("gives the test vectors", async () => {
    const vectors: [number, string][] = [
      [59, "94287082"],
      [1111111109, "07081804"],
      [1111111111, "14050471"],
      [1234567890, "89005924"],
      [2000000000, "69279037"],
      [20000000000, "65353130"],
    ];
    for (const [seconds, code] of vectors)
      expect(await hotp(RFC_SECRET, totpStep(new Date(seconds * 1000)), 8), String(seconds)).toBe(code);
  });

  it("accepts one step of drift either way, and no more", async () => {
    const now = new Date(1111111111 * 1000);
    const step = totpStep(now);
    for (const delta of [-1, 0, 1])
      expect(await matchingStep(RFC_SECRET, await hotp(RFC_SECRET, step + delta), now), String(delta)).toBe(
        step + delta,
      );
    for (const delta of [-2, 2])
      expect(await matchingStep(RFC_SECRET, await hotp(RFC_SECRET, step + delta), now)).toBeNull();
    expect(await matchingStep(RFC_SECRET, "12345", now)).toBeNull();
  });
});

describe("otpauthUri and recovery codes", () => {
  it("builds the link authenticator apps read", () => {
    expect(otpauthUri("JBSWY3DPEHPK3PXP", "ada lovelace")).toBe(
      "otpauth://totp/Tansu:ada%20lovelace?secret=JBSWY3DPEHPK3PXP&issuer=Tansu&algorithm=SHA1&digits=6&period=30",
    );
  });

  it("makes ten distinct codes of two groups of five base32 characters", () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) expect(code).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
  });
});
