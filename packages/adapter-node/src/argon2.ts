import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import type { PasswordHasher } from "@tansuhq/core";

// argon2id through node:crypto (ADR 0011), stored in PHC string format:
// $argon2id$v=19$m=<KiB>,t=<passes>,p=<lanes>$<salt>$<hash>, base64 unpadded.

export type Argon2idParams = { memoryKiB: number; passes: number; parallelism: number };

/** OWASP's minimum for argon2id: 19 MiB, 2 iterations, parallelism 1. */
export const ARGON2ID_MINIMUM: Argon2idParams = { memoryKiB: 19 * 1024, passes: 2, parallelism: 1 };

// Bounds on what `verify` accepts from a stored hash, so a corrupt row
// cannot make one login allocate gigabytes or run for minutes.
const MAX_MEMORY_KIB = 1024 * 1024;
const MAX_PASSES = 16;
const MAX_PARALLELISM = 16;
const SALT_BYTES = 16;
const TAG_BYTES = 32;

const PHC = /^\$argon2id\$v=19\$m=(\d{1,8}),t=(\d{1,3}),p=(\d{1,3})\$([A-Za-z0-9+/]{11,})\$([A-Za-z0-9+/]{22,})$/;

const b64 = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");

function derive(password: string, salt: Buffer, params: Argon2idParams, tagLength: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(
      "argon2id",
      {
        message: Buffer.from(password, "utf8"),
        nonce: salt,
        parallelism: params.parallelism,
        tagLength,
        memory: params.memoryKiB,
        passes: params.passes,
      },
      (error, key) => (error ? reject(error) : resolve(key)),
    );
  });
}

/** A hasher at `params`, which must be at or above {@link ARGON2ID_MINIMUM}. */
export function argon2idHasher(params: Argon2idParams = ARGON2ID_MINIMUM): PasswordHasher {
  if (
    params.memoryKiB < ARGON2ID_MINIMUM.memoryKiB ||
    params.passes < ARGON2ID_MINIMUM.passes ||
    params.parallelism < ARGON2ID_MINIMUM.parallelism ||
    params.memoryKiB > MAX_MEMORY_KIB ||
    params.passes > MAX_PASSES ||
    params.parallelism > MAX_PARALLELISM
  )
    throw new RangeError("argon2id: parameters below OWASP's minimum or above the accepted maximum");

  return {
    async hash(password) {
      const salt = randomBytes(SALT_BYTES);
      const tag = await derive(password, salt, params, TAG_BYTES);
      return `$argon2id$v=19$m=${params.memoryKiB},t=${params.passes},p=${params.parallelism}$${b64(salt)}$${b64(tag)}`;
    },
    async verify(password, encoded) {
      const match = PHC.exec(encoded);
      if (!match) return false;
      const stored = {
        memoryKiB: Number(match[1]),
        passes: Number(match[2]),
        parallelism: Number(match[3]),
      };
      if (
        stored.passes < 1 ||
        stored.parallelism < 1 ||
        stored.memoryKiB < 8 * stored.parallelism ||
        stored.memoryKiB > MAX_MEMORY_KIB ||
        stored.passes > MAX_PASSES ||
        stored.parallelism > MAX_PARALLELISM
      )
        return false;
      const salt = Buffer.from(match[4] ?? "", "base64");
      const expected = Buffer.from(match[5] ?? "", "base64");
      const actual = await derive(password, salt, stored, expected.length);
      return timingSafeEqual(actual, expected);
    },
  };
}
