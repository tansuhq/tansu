import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The custom page, one ES module, as ADR 0023 says a plugin builds
// them: library mode, with the modules the shell shares left as bare
// imports for its import map to resolve. Bundling React here instead would
// give the page a second copy, and its hooks would fail.

const SHARED = ["react", "react/jsx-runtime", "@tansuhq/ui", "@tansuhq/ui/spec", "@tansuhq/ui/chart"];

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "dist/pages",
    // Only dist/pages: tsc writes the plugin's own code beside it in dist/.
    emptyOutDir: true,
    // Library mode joins all CSS into one file unless split: the stylesheet is its own entry.
    cssCodeSplit: true,
    lib: {
      entry: {
        independence: fileURLToPath(new URL("src/pages/independence.tsx", import.meta.url)),
        pages: fileURLToPath(new URL("src/pages/pages.css", import.meta.url)),
      },
      formats: ["es"],
    },
    rolldownOptions: { external: SHARED },
  },
});
