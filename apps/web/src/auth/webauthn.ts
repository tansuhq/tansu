import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { WebAuthn } from "./passkeys.ts";

/** The browser's WebAuthn, through @simplewebauthn/browser. */
export const browserWebAuthn: WebAuthn = {
  supported: browserSupportsWebAuthn,
  create: startRegistration as WebAuthn["create"],
  get: startAuthentication as WebAuthn["get"],
};
