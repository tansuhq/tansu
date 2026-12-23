import type { Context } from "hono";
import { type Cidr, insideAny, parseAddress, parseCidr } from "./cidr.ts";

// Who a login attempt comes from, for the limit on failed logins (#363).
// Behind a reverse proxy every connection is the proxy's, so its visitors
// would share one count and any of them could block the others. The proxies
// an operator lists in TANSU_TRUSTED_PROXIES are believed about the address
// they add to X-Forwarded-For; nobody else is.

/**
 * One spelling per visitor, so a count cannot be split. An IPv6 visitor is
 * their /64: a provider hands out at least that much, and whoever has one
 * could try from a new address each time.
 */
const spelled = (address: Uint8Array): string =>
  address.length === 4
    ? address.join(".")
    : `${Array.from(address.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("")}/64`;

/**
 * The nearest address that is not one of `proxies`: the peer itself, or the
 * last one in `forwarded` that a listed proxy vouches for. Each proxy appends
 * the address it was called from, so the list is read from the right and what
 * a visitor wrote in it, on the left, is never reached.
 */
export function visitorAddress(
  peer: string | undefined,
  forwarded: string | undefined,
  proxies: readonly Cidr[],
): string | undefined {
  const parsed = peer === undefined ? null : parseAddress(peer);
  if (peer === undefined || parsed === null) return peer;
  let nearest = spelled(parsed);
  if (!insideAny(proxies, peer)) return nearest;
  for (const entry of (forwarded ?? "").split(",").reverse()) {
    const address = parseAddress(entry);
    // Not an address: nothing further left can be trusted either.
    if (address === null) return nearest;
    nearest = spelled(address);
    if (!insideAny(proxies, entry.trim())) return nearest;
  }
  return nearest;
}

/** `visitorAddress` for each request; says once when a proxy nobody listed seems to be in front. */
export function visitorOf(options: {
  peer: (c: Context) => string | undefined;
  proxies: readonly string[];
  log?: ((line: string) => void) | undefined;
}): (c: Context) => string | undefined {
  const cidrs = options.proxies.map((text) => parseCidr(text)).filter((cidr): cidr is Cidr => cidr !== null);
  let said = false;
  return (c) => {
    const peer = options.peer(c);
    const forwarded = c.req.header("X-Forwarded-For");
    if (forwarded !== undefined && !said && peer !== undefined && !insideAny(cidrs, peer)) {
      said = true;
      options.log?.(
        JSON.stringify({
          level: "warn",
          message:
            "a login came through a proxy that TANSU_TRUSTED_PROXIES does not list: all its visitors share one limit on failed logins",
          proxy: peer,
        }),
      );
    }
    return visitorAddress(peer, forwarded, cidrs);
  };
}
