// A software WebAuthn authenticator for tests: it answers
// `navigator.credentials.create` and `.get` the way a platform
// authenticator does, with an ES256 key, "none" attestation, and knobs to
// forge what a test needs (another origin or rp id, no user verification,
// a counter that went down). Synthetic keys only.

const encoder = new TextEncoder();
const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const fromB64url = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));
const sha256 = async (bytes: Uint8Array<ArrayBuffer>) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor>;

function head(major: number, length: number): Uint8Array {
  if (length < 24) return Uint8Array.of((major << 5) | length);
  if (length < 256) return Uint8Array.of((major << 5) | 24, length);
  return Uint8Array.of((major << 5) | 25, length >> 8, length & 0xff);
}

/** Enough CBOR for attestation objects and COSE keys. */
function cbor(value: Cbor): Uint8Array {
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (typeof value === "string") {
    const bytes = encoder.encode(value);
    return concat(head(3, bytes.length), bytes);
  }
  if (value instanceof Uint8Array) return concat(head(2, value.length), value);
  return concat(head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)]));
}

/** WebCrypto signs ECDSA as r‖s; WebAuthn wants DER. */
function der(raw: Uint8Array): Uint8Array {
  const int = (bytes: Uint8Array) => {
    let start = 0;
    while (start < bytes.length - 1 && bytes[start] === 0) start++;
    const body = bytes.slice(start);
    const padded = (body[0] ?? 0) & 0x80 ? concat(Uint8Array.of(0), body) : body;
    return concat(Uint8Array.of(0x02, padded.length), padded);
  };
  const seq = concat(int(raw.slice(0, 32)), int(raw.slice(32)));
  return concat(Uint8Array.of(0x30, seq.length), seq);
}

type CryptoKeyPair = { publicKey: CryptoKey; privateKey: CryptoKey };

const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

function counterBytes(counter: number) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, counter);
  return bytes;
}

export type Ceremony = { origin: string; rpId: string; userVerified?: boolean; challenge?: string };

export class SoftAuthenticator {
  readonly id = crypto.getRandomValues(new Uint8Array(16));
  counter = 0;
  userHandle: string | undefined;
  #keys: CryptoKeyPair | undefined;

  get credentialId(): string {
    return b64url(this.id);
  }

  async #pair(): Promise<CryptoKeyPair> {
    this.#keys ??= (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    return this.#keys;
  }

  /** The answer to `create(options)`, serialised as @simplewebauthn/browser does. */
  async create(
    options: { challenge: string; user: { id: string } },
    { origin, rpId, userVerified = true, challenge = options.challenge }: Ceremony,
  ) {
    this.userHandle = options.user.id;
    const { publicKey } = await this.#pair();
    const jwk = await crypto.subtle.exportKey("jwk", publicKey);
    const cose = cbor(
      new Map<Cbor, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, fromB64url(jwk.x ?? "")],
        [-3, fromB64url(jwk.y ?? "")],
      ]),
    );
    const flags = UP | AT | (userVerified ? UV : 0);
    const authData = concat(
      await sha256(encoder.encode(rpId)),
      Uint8Array.of(flags),
      counterBytes(this.counter),
      new Uint8Array(16),
      Uint8Array.of(this.id.length >> 8, this.id.length & 0xff),
      this.id,
      cose,
    );
    const clientData = encoder.encode(
      JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }),
    );
    const attestationObject = cbor(
      new Map<Cbor, Cbor>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: "public-key" as const,
      response: {
        clientDataJSON: b64url(clientData),
        attestationObject: b64url(attestationObject),
        transports: ["internal"],
      },
      clientExtensionResults: {},
    };
  }

  /** The answer to `get(options)`; the counter goes up by one first, unless `counter` says what to send. */
  async get(
    options: { challenge: string },
    {
      origin,
      rpId,
      userVerified = true,
      challenge = options.challenge,
      counter,
      userHandle = this.userHandle,
    }: Ceremony & { counter?: number; userHandle?: string | undefined },
  ) {
    if (counter === undefined) this.counter += 1;
    const authData = concat(
      await sha256(encoder.encode(rpId)),
      Uint8Array.of(UP | (userVerified ? UV : 0)),
      counterBytes(counter ?? this.counter),
    );
    const clientData = encoder.encode(JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }));
    const signed = concat(authData, await sha256(clientData));
    const raw = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, (await this.#pair()).privateKey, signed),
    );
    return {
      id: this.credentialId,
      rawId: this.credentialId,
      type: "public-key" as const,
      response: {
        clientDataJSON: b64url(clientData),
        authenticatorData: b64url(authData),
        signature: b64url(der(raw)),
        ...(userHandle === undefined ? {} : { userHandle }),
      },
      clientExtensionResults: {},
    };
  }
}
