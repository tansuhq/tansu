import { describe, expect, it } from "vitest";
import { createRedactor, REDACTED, redactStoredSecrets } from "../src/redact.ts";

// The log redactor for write-only plugin secrets (M2-14).

const schema = { properties: { key: { type: "string", "x-tansu-secret": true }, name: { type: "string" } } };

describe("createRedactor", () => {
  it("hides each plugin's secret values, raw and JSON-escaped, longest first", () => {
    const redactor = createRedactor();
    redactor.update("a", schema, { key: 'ab"cd', name: "visible" });
    redactor.update("b", schema, { key: "abcdef-long" });
    redactor.update("c", schema, { key: "abc" });
    const line = JSON.stringify({ a: 'ab"cd', b: "abcdef-long", c: "abc", n: "visible" });
    expect(redactor.redact(line)).toBe(`{"a":"${REDACTED}","b":"${REDACTED}","c":"abc","n":"visible"}`);
    expect(redactor.redact('ab"cd')).toBe(REDACTED);
  });

  it("forgets a plugin's old value, and ignores a plugin without a schema or settings", () => {
    const redactor = createRedactor();
    redactor.update("a", schema, { key: "first-key" });
    redactor.update("a", schema, { key: "second-key" });
    expect(redactor.redact("first-key second-key")).toBe(`first-key ${REDACTED}`);
    redactor.update("a", undefined, { key: "second-key" });
    redactor.update("b", schema, null);
    expect(redactor.redact("second-key")).toBe("second-key");
    redactStoredSecrets(
      redactor,
      new Map([
        ["a", { ok: true as const, schema: schema as never }],
        ["b", { ok: false as const, reason: "bad" }],
      ]),
      new Map([["a", { key: "stored-key" }]]),
    );
    expect(redactor.redact("stored-key")).toBe(REDACTED);
  });
});
