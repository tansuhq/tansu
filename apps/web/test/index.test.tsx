import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App, packageName } from "../src/index.ts";

describe("web", () => {
  it("exports its package name", () => {
    expect(packageName).toBe("web");
  });

  it("renders the placeholder page", () => {
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain("<h1>Tansu</h1>");
  });
});
