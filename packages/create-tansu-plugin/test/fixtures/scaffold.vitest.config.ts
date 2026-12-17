import { defineConfig } from "vitest/config";

// Runs a scaffolded plugin's own tests against this repository's packages:
// their sources, as the root config does, so no build is needed first.
export default defineConfig({
  resolve: { conditions: ["@tansuhq/source"] },
  ssr: { resolve: { conditions: ["@tansuhq/source"] } },
  test: { include: ["test/**/*.test.{ts,tsx}"] },
});
