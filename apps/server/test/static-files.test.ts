import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { acceptsGzip, createStaticFiles, matchesEtag } from "../src/static-files.ts";

const file = (content: string | Buffer) => {
  const path = join(mkdtempSync(join(tmpdir(), "tansu-static-")), "page.js");
  writeFileSync(path, content);
  return path;
};

describe("createStaticFiles", () => {
  it("reads a file once and again when it changes", async () => {
    const path = file("one ".repeat(500));
    const read = createStaticFiles();
    const first = await read(path, true);
    expect(first.gzipped?.length).toBeLessThan(first.bytes.length);
    expect(await read(path, true)).toBe(first);
    writeFileSync(path, "two ".repeat(500));
    utimesSync(path, new Date(), new Date(Date.now() + 5000));
    const second = await read(path, true);
    expect(Buffer.from(second.bytes).toString()).toBe("two ".repeat(500));
    expect(second.etag).not.toBe(first.etag);
  });

  it("does not keep or compress a very large file", async () => {
    const path = file(Buffer.alloc(4 * 1024 * 1024 + 1));
    const read = createStaticFiles();
    const first = await read(path, true);
    expect(first.gzipped).toBeNull();
    expect(await read(path, true)).not.toBe(first);
  });

  it("fails for a file that is gone", async () => {
    const path = file("x");
    rmSync(path);
    await expect(createStaticFiles()(path, true)).rejects.toThrow(/ENOENT/);
  });
});

describe("request headers", () => {
  it("reads Accept-Encoding, a refusal with q=0 included", () => {
    for (const header of ["gzip", "br, gzip;q=0.5", "GZIP"]) expect(acceptsGzip(header), header).toBe(true);
    for (const header of [undefined, "", "br", "gzip;q=0", "gzip; q=0.0", "xgzip"])
      expect(acceptsGzip(header), String(header)).toBe(false);
  });

  it("compares If-None-Match weakly, in a list or as a star", () => {
    for (const header of ['W/"a"', '"a"', '"b", W/"a"', "*"]) expect(matchesEtag(header, 'W/"a"'), header).toBe(true);
    for (const header of [undefined, "", '"b"', "a"]) expect(matchesEtag(header, 'W/"a"'), String(header)).toBe(false);
  });
});
