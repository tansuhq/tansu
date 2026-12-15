/**
 * Password hashing, supplied by the platform adapter: Node has argon2id in
 * node:crypto, Web Crypto has none (ADR 0011). `hash` returns a PHC string;
 * `verify` answers false for a wrong password and for a malformed hash.
 */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, encoded: string): Promise<boolean>;
}

/** Length limits for a new password, in UTF-16 code units. */
export const PASSWORD_MIN_LENGTH = 15;
export const PASSWORD_MAX_LENGTH = 1024;
