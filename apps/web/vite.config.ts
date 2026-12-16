import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build, defineConfig, type Plugin } from "vite";
import { precacheList, type ShellManifest } from "./src/pwa/routing.ts";
import { importMap, sharedEntries } from "./src/shared/index.ts";

// ADR 0023: the shims for the shared modules are extra entries, emitted
// unhashed at /shared/<entry>.js with their exports kept, so React and the
// UI kit end up in chunks the shell and custom pages share. The import map
// goes inline at the top of <head>, before any module script; the server
// adds its hash to the CSP's script-src.

const inlineImportMap = (): Plugin => ({
  name: "tansu-import-map",
  transformIndexHtml: () => [
    { tag: "script", attrs: { type: "importmap" }, children: JSON.stringify(importMap()), injectTo: "head-prepend" },
  ],
});

// M2-23: once the shell is written, sw.js is built on its own as a classic
// script (module workers are not everywhere yet), with the precache list
// and a version that changes whenever any precached file's content does:
// index.html and /shared/*.js keep their names across builds.
const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
  );

const serviceWorker = (): Plugin => {
  let outDir = "";
  return {
    name: "tansu-service-worker",
    apply: "build",
    configResolved: (config) => {
      outDir = config.build.outDir.startsWith(sep) ? config.build.outDir : join(config.root, config.build.outDir);
    },
    closeBundle: async () => {
      const names = filesUnder(outDir)
        .map((file) => relative(outDir, file).split(sep).join("/"))
        .filter((name) => name !== "sw.js");
      const files = precacheList(names);
      const hash = createHash("sha256");
      for (const path of files) {
        hash.update(path);
        hash.update(readFileSync(join(outDir, path === "/" ? "index.html" : path.slice(1))));
      }
      const shell: ShellManifest = { version: hash.digest("hex").slice(0, 16), files };
      await build({
        configFile: false,
        logLevel: "warn",
        define: { __TANSU_SHELL__: JSON.stringify(shell) },
        build: {
          outDir,
          emptyOutDir: false,
          copyPublicDir: false,
          lib: {
            entry: fileURLToPath(new URL("src/pwa/sw-entry.ts", import.meta.url)),
            formats: ["iife"],
            name: "tansuShellWorker",
            fileName: () => "sw.js",
          },
        },
      });
    },
  };
};

export default defineConfig({
  plugins: [react(), tailwindcss(), inlineImportMap(), serviceWorker()],
  build: {
    rolldownOptions: {
      input: {
        index: fileURLToPath(new URL("index.html", import.meta.url)),
        ...sharedEntries(fileURLToPath(new URL("src/shared", import.meta.url))),
      },
      preserveEntrySignatures: "exports-only",
      output: {
        entryFileNames: (chunk) => (chunk.name.startsWith("shared/") ? "[name].js" : "assets/[name]-[hash].js"),
      },
    },
  },
});
