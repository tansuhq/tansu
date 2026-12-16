import { describe, expect, it } from "vitest";
import { cidrContains, insideAny, parseAddress, parseCidr } from "../src/auth/cidr.ts";

const bytes = (text: string) => [...(parseAddress(text) ?? [])];

describe("parseAddress", () => {
  it("reads IPv4, IPv6 in its short forms, brackets, zones and IPv4-mapped addresses", () => {
    expect(bytes("192.0.2.1")).toEqual([192, 0, 2, 1]);
    expect(bytes("::1")).toEqual([...Array(15).fill(0), 1]);
    expect(bytes("2001:db8::")).toEqual([0x20, 0x01, 0x0d, 0xb8, ...Array(12).fill(0)]);
    expect(bytes("[fe80::1%eth0]")).toEqual([0xfe, 0x80, ...Array(13).fill(0), 1]);
    expect(bytes("::ffff:192.0.2.1")).toEqual([192, 0, 2, 1]);
    expect(bytes("64:ff9b::192.0.2.1").slice(12)).toEqual([192, 0, 2, 1]);
    expect(bytes("1:2:3:4:5:6:7:8")).toHaveLength(16);
  });

  it("reads a long run of zone separators in linear time", () => {
    const started = performance.now();
    expect(parseAddress(`::1${"%".repeat(100_000)}`)).not.toBeNull();
    expect(parseAddress("%".repeat(100_000))).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("refuses what is not an address", () => {
    for (const bad of [
      "",
      "1.2.3",
      "1.2.3.256",
      "01.2.3.4",
      "1::2::3",
      "1:2:3:4:5:6:7:8:9",
      "1:2:3:4:5:6:7",
      "g::1",
      "::1.2.3",
      "a.b.c.d",
      "1:2:3:4:5:6:7::8",
    ])
      expect(parseAddress(bad), bad).toBeNull();
  });
});

describe("parseCidr and cidrContains", () => {
  it("parses ranges and bare hosts, and refuses bad prefixes", () => {
    expect(parseCidr("10.0.0.0/8")?.text).toBe("10.0.0.0/8");
    expect(parseCidr(" 192.0.2.7 ")?.text).toBe("192.0.2.7/32");
    expect(parseCidr("2001:db8::/32")?.prefix).toBe(32);
    expect(parseCidr("::1")?.prefix).toBe(128);
    for (const bad of ["10.0.0.0/33", "::/129", "10.0.0.0/x", "10.0.0.0/8/8", "nope/8", "10.0.0.0/"])
      expect(parseCidr(bad), bad).toBeNull();
  });

  it("matches addresses inside a range, of the same family only", () => {
    const net = parseCidr("172.16.0.0/12");
    if (!net) throw new Error("no cidr");
    expect(cidrContains(net, parseAddress("172.31.255.255") ?? new Uint8Array())).toBe(true);
    expect(cidrContains(net, parseAddress("172.32.0.0") ?? new Uint8Array())).toBe(false);
    expect(cidrContains(net, parseAddress("::ffff:172.16.0.1") ?? new Uint8Array())).toBe(true);
    expect(cidrContains(net, parseAddress("2001:db8::1") ?? new Uint8Array())).toBe(false);
    const v6 = [parseCidr("2001:db8:abcd::/48"), parseCidr("0.0.0.0/0")].flatMap((c) => (c ? [c] : []));
    expect(insideAny(v6, "2001:db8:abcd:1::5")).toBe(true);
    expect(insideAny(v6, "2001:db8:abce::5")).toBe(false);
    expect(insideAny(v6, "203.0.113.9")).toBe(true);
    expect(insideAny(v6, undefined)).toBe(false);
    expect(insideAny(v6, "garbage")).toBe(false);
  });
});
