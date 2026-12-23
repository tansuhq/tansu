import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A stand-in npm registry for the install pipeline's tests: it serves a
// packument per package and the tarballs `npm pack` made from fixture
// directories written here, and answers npm's search API. No network beyond
// 127.0.0.1.

export type FixturePackage = {
  /** package.json, written as is. */
  pkg: Record<string, unknown> & { name: string; version: string };
  /** Other files, by path inside the package. */
  files?: Record<string, string>;
  /** Replaces fields of this version's registry metadata only, not the tarball's package.json. */
  metadata?: Record<string, unknown>;
};

export type FakeRegistry = {
  url: string;
  /** Request paths, in order. */
  requests: string[];
  close(): Promise<void>;
};

/** A synthetic plugin package.json, valid for this core unless overridden. */
export function pluginPackage(name: string, version: string, tansu: Record<string, unknown> = {}, extra = {}) {
  return {
    name,
    version,
    type: "module",
    license: "MIT",
    keywords: ["tansu-plugin"],
    engines: { tansu: ">=0.0.0" },
    exports: { ".": "./index.js" },
    tansu: { manifest: 1, id: name.replace(/^.*tansu-plugin-/, ""), kind: "analysis", runtimes: ["node"], ...tansu },
    ...extra,
  };
}

const PLUGIN_SOURCE = `export default { setup() {} };\n`;

export async function startRegistry(packages: readonly FixturePackage[]): Promise<FakeRegistry> {
  const root = mkdtempSync(join(tmpdir(), "tansu-registry-"));
  const tarballs = join(root, "tarballs");
  mkdirSync(tarballs);
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    const path = decodeURIComponent(req.url ?? "/");
    requests.push(path);
    if (path.startsWith("/-/tarballs/")) {
      try {
        res.end(readFileSync(join(tarballs, path.slice("/-/tarballs/".length))));
      } catch {
        res.statusCode = 404;
        res.end();
      }
      return;
    }
    if (path.startsWith("/-/v1/search?")) {
      // npm's search API, enough of it for the catalog: `keywords:<k>`, from, size.
      const query = new URLSearchParams(path.slice("/-/v1/search?".length));
      const keyword = (query.get("text") ?? "").replace(/^keywords:/, "");
      const matches = [...packuments.values()]
        .map((entry) => entry.versions[entry["dist-tags"].latest ?? ""] as Record<string, unknown>)
        .filter((latest) => Array.isArray(latest.keywords) && latest.keywords.includes(keyword));
      const from = Number(query.get("from") ?? 0);
      const objects = matches.slice(from, from + Number(query.get("size") ?? 20)).map((latest) => ({
        package: {
          name: latest.name,
          version: latest.version,
          description: latest.description,
          keywords: latest.keywords,
        },
      }));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ objects, total: matches.length }));
      return;
    }
    const doc = packuments.get(path.slice(1));
    res.statusCode = doc ? 200 : 404;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(doc ?? { error: "not_found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/`;

  const packuments = new Map<
    string,
    { name: string; "dist-tags": Record<string, string>; versions: Record<string, unknown> }
  >();
  for (const [index, { pkg, files = {}, metadata = {} }] of packages.entries()) {
    const dir = join(root, `src-${index}`);
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2));
    writeFileSync(join(dir, "index.js"), PLUGIN_SOURCE);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    const file = execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", tarballs, "--silent"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    const bytes = readFileSync(join(tarballs, file));
    const entry = packuments.get(pkg.name) ?? { name: pkg.name, "dist-tags": {}, versions: {} };
    entry.versions[pkg.version] = {
      ...pkg,
      ...metadata,
      dist: {
        tarball: `${url}-/tarballs/${file}`,
        shasum: createHash("sha1").update(bytes).digest("hex"),
        integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      },
    };
    entry["dist-tags"].latest = pkg.version;
    packuments.set(pkg.name, entry);
  }

  return {
    url,
    requests,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
