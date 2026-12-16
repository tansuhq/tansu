import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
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

export default defineConfig({
  plugins: [react(), tailwindcss(), inlineImportMap()],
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
