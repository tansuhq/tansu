import { describe, expect, it } from "vitest";
import { FailureLimiter } from "../src/auth/rate-limit.ts";

function limiter(limit = 3, windowMs = 1000, maxKeys = 100) {
  let now = 0;
  const l = new FailureLimiter({ limit, windowMs, now: () => now, maxKeys });
  return { l, advance: (ms: number) => (now += ms) };
}

describe("FailureLimiter", () => {
  it("blocks a key at the limit until its window ends", () => {
    const { l, advance } = limiter();
    l.fail("a");
    l.fail("a");
    expect(l.retryAfter("a")).toBe(0);
    l.fail("a");
    expect(l.retryAfter("a")).toBe(1000);
    advance(400);
    expect(l.retryAfter("a")).toBe(600);
    expect(l.retryAfter("b")).toBe(0);
    advance(600);
    expect(l.retryAfter("a")).toBe(0);
    expect(l.size).toBe(0);
  });

  it("starts a new window after the old one ends", () => {
    const { l, advance } = limiter();
    l.fail("a");
    l.fail("a");
    advance(1000);
    l.fail("a");
    l.fail("a");
    expect(l.retryAfter("a")).toBe(0);
  });

  it("reset forgets a key; forgive takes back one failure", () => {
    const { l } = limiter();
    for (let i = 0; i < 3; i++) l.fail("a");
    l.forgive("a");
    expect(l.retryAfter("a")).toBe(0);
    l.fail("a");
    expect(l.retryAfter("a")).toBeGreaterThan(0);
    l.reset("a");
    expect(l.retryAfter("a")).toBe(0);
    l.fail("b");
    l.forgive("b");
    expect(l.size).toBe(0);
    l.forgive("nobody");
  });

  it("keeps at most maxKeys entries, dropping expired ones, then the oldest", () => {
    const { l, advance } = limiter(3, 1000, 2);
    l.fail("a");
    advance(1000);
    l.fail("b");
    l.fail("c");
    expect(l.size).toBe(2);
    l.fail("d");
    expect(l.size).toBe(2);
    expect(l.retryAfter("b")).toBe(0);
  });
});
