// IP addresses and CIDR ranges for the trusted-header mode (M2-05), without
// node:net so the core stays portable. An IPv4-mapped IPv6 address
// (::ffff:192.0.2.1, what a dual-stack socket reports) counts as IPv4.

export type Cidr = { bytes: Uint8Array; prefix: number; text: string };

function ipv4(text: string): Uint8Array | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const bytes = parts.map((part) => (/^(0|[1-9]\d{0,2})$/.test(part) ? Number(part) : 256));
  return bytes.every((byte) => byte <= 255) ? Uint8Array.from(bytes) : null;
}

function ipv6(text: string): Uint8Array | null {
  let head = text;
  let tail4: Uint8Array | null = null;
  const lastColon = text.lastIndexOf(":");
  if (text.includes(".")) {
    tail4 = ipv4(text.slice(lastColon + 1));
    if (!tail4) return null;
    head = `${text.slice(0, lastColon + 1)}0:0`;
  }
  const halves = head.split("::");
  if (halves.length > 2) return null;
  const groups = (part: string) => (part === "" ? [] : part.split(":"));
  const left = groups(halves[0] ?? "");
  const right = halves.length === 2 ? groups(halves[1] ?? "") : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const all = [...left, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...right];
  if (!all.every((group) => /^[0-9a-fA-F]{1,4}$/.test(group))) return null;
  const bytes = new Uint8Array(16);
  all.forEach((group, i) => {
    const value = Number.parseInt(group, 16);
    bytes[i * 2] = value >> 8;
    bytes[i * 2 + 1] = value & 0xff;
  });
  if (tail4) bytes.set(tail4, 12);
  return bytes;
}

const MAPPED_PREFIX = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff];

/** The address's bytes, 4 for IPv4 (mapped IPv6 included) or 16 for IPv6; null when it is not one. */
export function parseAddress(text: string): Uint8Array | null {
  const trimmed = text.trim();
  const unbracketed = trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  const zone = unbracketed.indexOf("%");
  const plain = zone === -1 ? unbracketed : unbracketed.slice(0, zone);
  if (!plain.includes(":")) return ipv4(plain);
  const bytes = ipv6(plain);
  if (bytes && MAPPED_PREFIX.every((byte, i) => bytes[i] === byte)) return bytes.slice(12);
  return bytes;
}

/** `192.0.2.0/24`, `2001:db8::/32`, or a bare address for that one host; null when malformed. */
export function parseCidr(text: string): Cidr | null {
  const [address = "", prefixText, ...rest] = text.trim().split("/");
  if (rest.length > 0) return null;
  const bytes = parseAddress(address);
  if (!bytes) return null;
  const max = bytes.length * 8;
  if (prefixText !== undefined && !/^\d{1,3}$/.test(prefixText)) return null;
  const prefix = prefixText === undefined ? max : Number(prefixText);
  if (prefix > max) return null;
  return { bytes, prefix, text: `${address}/${prefix}` };
}

/** True when `address` lies inside `cidr`; addresses of the other family never do. */
export function cidrContains(cidr: Cidr, address: Uint8Array): boolean {
  if (address.length !== cidr.bytes.length) return false;
  let bits = cidr.prefix;
  for (let i = 0; bits > 0; i++, bits -= 8) {
    const mask = bits >= 8 ? 0xff : (0xff << (8 - bits)) & 0xff;
    if (((address[i] ?? 0) & mask) !== ((cidr.bytes[i] ?? 0) & mask)) return false;
  }
  return true;
}

/** True when the address text lies inside any of `cidrs`. */
export function insideAny(cidrs: readonly Cidr[], address: string | undefined): boolean {
  const bytes = address === undefined ? null : parseAddress(address);
  return bytes !== null && cidrs.some((cidr) => cidrContains(cidr, bytes));
}
