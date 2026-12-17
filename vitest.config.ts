import { defineConfig } from "vitest/config";

// Rule 14, docs/architecture/rules-registry.md: every logic module keeps at
// least 80% line coverage on its own, so one well-tested file cannot hide
// an untested one.
export default defineConfig({
  // Workspace packages export their TypeScript sources under this condition,
  // so tests run without a build; Node and tsc use the built dist/.
  resolve: { conditions: ["@tansuhq/source"] },
  ssr: { resolve: { conditions: ["@tansuhq/source"] } },
  test: {
    include: ["{apps,packages,plugins,themes}/*/test/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      include: ["{apps,packages,plugins,themes}/*/src/**/*.{ts,tsx}"],
      // Entry points that only wire the app to the DOM, the process or argv
      // hold no logic; what they call is tested.
      exclude: [
        "apps/web/src/main.tsx",
        "apps/web/src/pwa/sw-entry.ts",
        "apps/server/src/main.ts",
        "apps/server/src/supervise.ts",
        "apps/server/src/admin-main.ts",
        "packages/cli/src/bin.ts",
        "packages/create-tansu-plugin/src/bin.ts",
        "**/*.d.ts",
      ],
      reporter: ["text", "json-summary"],
      thresholds: {
        lines: 80,
        perFile: true,
      },
    },
  },
});
