import { describe, expect, it } from "vitest";
import { ARGON2ID_MINIMUM, argon2idHasher } from "../src/argon2.ts";

describe("argon2idHasher", () => {
  const hasher = argon2idHasher();

  it("hashes into a PHC string at OWASP's minimum and verifies it", async () => {
    const encoded = await hasher.hash("correct horse battery staple");
    expect(encoded).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(await hasher.verify("correct horse battery staple", encoded)).toBe(true);
  });

  it("rejects a wrong password and salts every hash", async () => {
    const a = await hasher.hash("correct horse battery staple");
    const b = await hasher.hash("correct horse battery staple");
    expect(a).not.toBe(b);
    expect(await hasher.verify("correct horse battery stapler", a)).toBe(false);
    expect(await hasher.verify("", a)).toBe(false);
  });

  it("verifies with the parameters stored in the hash", async () => {
    const stronger = argon2idHasher({ memoryKiB: 32 * 1024, passes: 3, parallelism: 1 });
    const encoded = await stronger.hash("a password long enough");
    expect(encoded).toContain("$m=32768,t=3,p=1$");
    expect(await hasher.verify("a password long enough", encoded)).toBe(true);
  });

  it("answers false for a malformed or out-of-bounds hash instead of throwing", async () => {
    const good = await hasher.hash("pw");
    for (const encoded of [
      "",
      "plain text",
      good.replace("argon2id", "argon2i"),
      good.replace("v=19", "v=16"),
      good.replace("m=19456", "m=99999999"),
      good.replace("t=2", "t=100"),
      good.replace("p=1", "p=0"),
      good.replace("m=19456", "m=4"),
      `${good}$extra`,
    ])
      expect(await hasher.verify("pw", encoded)).toBe(false);
  });

  it("refuses parameters below OWASP's minimum or above the bounds", () => {
    expect(() => argon2idHasher({ ...ARGON2ID_MINIMUM, memoryKiB: 8 * 1024 })).toThrow(RangeError);
    expect(() => argon2idHasher({ ...ARGON2ID_MINIMUM, passes: 1 })).toThrow(RangeError);
    expect(() => argon2idHasher({ ...ARGON2ID_MINIMUM, parallelism: 0 })).toThrow(RangeError);
    expect(() => argon2idHasher({ ...ARGON2ID_MINIMUM, memoryKiB: 4 * 1024 * 1024 })).toThrow(RangeError);
    expect(() => argon2idHasher({ ...ARGON2ID_MINIMUM, passes: 99 })).toThrow(RangeError);
    expect(() => argon2idHasher({ ...ARGON2ID_MINIMUM, parallelism: 64 })).toThrow(RangeError);
  });
});
