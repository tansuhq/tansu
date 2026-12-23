import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { type Cidr, parseCidr } from "../src/auth/cidr.ts";
import { visitorAddress, visitorOf } from "../src/auth/visitor.ts";

const cidrs = (...texts: string[]) => texts.map((text) => parseCidr(text) as Cidr);
const PROXIES = cidrs("172.18.0.0/16", "fd00:1::/64");

describe("visitorAddress", () => {
  it("is the peer when no listed proxy is in front, whatever the header says", () => {
    expect(visitorAddress("203.0.113.9", "198.51.100.1", PROXIES)).toBe("203.0.113.9");
    expect(visitorAddress("172.18.0.3", "198.51.100.1", [])).toBe("172.18.0.3");
    expect(visitorAddress(undefined, "198.51.100.1", PROXIES)).toBeUndefined();
  });

  it("is what the listed proxy added, not what the visitor wrote before it", () => {
    expect(visitorAddress("172.18.0.3", "198.51.100.1", PROXIES)).toBe("198.51.100.1");
    expect(visitorAddress("::ffff:172.18.0.3", "1.1.1.1, 2.2.2.2, 198.51.100.1", PROXIES)).toBe("198.51.100.1");
  });

  it("passes over a chain of listed proxies, and stays with the last one when nobody else is named", () => {
    expect(visitorAddress("172.18.0.3", "1.1.1.1, 198.51.100.1, 172.18.0.9, fd00:1::2", PROXIES)).toBe("198.51.100.1");
    expect(visitorAddress("172.18.0.3", undefined, PROXIES)).toBe("172.18.0.3");
    expect(visitorAddress("172.18.0.3", "172.18.0.7", PROXIES)).toBe("172.18.0.7");
  });

  it("stops at what is not an address", () => {
    expect(visitorAddress("172.18.0.3", "198.51.100.1, unknown", PROXIES)).toBe("172.18.0.3");
    expect(visitorAddress("172.18.0.3", "198.51.100.1, nonsense, 172.18.0.9", PROXIES)).toBe("172.18.0.9");
  });

  it("counts an IPv6 visitor by their /64, whatever address in it they use", () => {
    const one = visitorAddress("2001:db8:1:2::1", undefined, []);
    expect(visitorAddress("2001:db8:1:2:ffff:ffff:ffff:ffff", undefined, [])).toBe(one);
    expect(visitorAddress("2001:db8:1:3::1", undefined, [])).not.toBe(one);
  });

  it("spells an address one way", () => {
    const one = visitorAddress("172.18.0.3", "2001:db8::1", PROXIES);
    expect(visitorAddress("172.18.0.3", "2001:0DB8:0:0::0001", PROXIES)).toBe(one);
    expect(visitorAddress("172.18.0.3", "::ffff:198.51.100.1", PROXIES)).toBe("198.51.100.1");
  });
});

describe("visitorOf", () => {
  it("warns once about a proxy that is not listed, and not about a listed one", async () => {
    const ask = async (proxies: string[], headers: Record<string, string>) => {
      const lines: string[] = [];
      const visitor = visitorOf({ peer: () => "10.0.0.7", proxies, log: (line) => lines.push(line) });
      const app = new Hono().get("/", (c) => c.text(visitor(c) ?? "none"));
      const seen = [];
      for (let i = 0; i < 2; i++) seen.push(await (await app.request("/", { headers })).text());
      return { seen, lines };
    };
    const forwarded = { "X-Forwarded-For": "198.51.100.1" };
    const unlisted = await ask([], forwarded);
    expect(unlisted.seen).toEqual(["10.0.0.7", "10.0.0.7"]);
    expect(unlisted.lines).toHaveLength(1);
    expect(JSON.parse(unlisted.lines[0] ?? "")).toMatchObject({ level: "warn", proxy: "10.0.0.7" });
    expect(await ask(["10.0.0.0/8"], forwarded)).toEqual({ seen: ["198.51.100.1", "198.51.100.1"], lines: [] });
    expect((await ask([], {})).lines).toEqual([]);
  });
});
