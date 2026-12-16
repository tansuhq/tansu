import { describe, expect, it } from "vitest";
import { followColourScheme, type ModeQuery } from "../src/color-scheme.ts";

function fakeQuery(matches: boolean) {
  const listeners = new Set<(event: { matches: boolean }) => void>();
  const query: ModeQuery = {
    matches,
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
  };
  return {
    query,
    fire: (dark: boolean) => {
      for (const listener of listeners) listener({ matches: dark });
    },
    listeners,
  };
}

function fakeRoot(): HTMLElement {
  return { dataset: {} } as unknown as HTMLElement;
}

describe("followColourScheme", () => {
  it("starts in light mode when the system prefers light", () => {
    const root = fakeRoot();
    followColourScheme(root, fakeQuery(false).query);
    expect(root.dataset.mode).toBe("light");
  });

  it("starts in dark mode when the system prefers dark", () => {
    const root = fakeRoot();
    followColourScheme(root, fakeQuery(true).query);
    expect(root.dataset.mode).toBe("dark");
  });

  it("follows a change of the system setting", () => {
    const root = fakeRoot();
    const { query, fire } = fakeQuery(false);
    followColourScheme(root, query);
    fire(true);
    expect(root.dataset.mode).toBe("dark");
    fire(false);
    expect(root.dataset.mode).toBe("light");
  });

  it("stops following once the returned function runs", () => {
    const root = fakeRoot();
    const { query, fire, listeners } = fakeQuery(false);
    const stop = followColourScheme(root, query);
    stop();
    fire(true);
    expect(root.dataset.mode).toBe("light");
    expect(listeners.size).toBe(0);
  });
});
