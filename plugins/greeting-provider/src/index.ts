import type { ContractImplementation, Greeting } from "@tansuhq/contracts";
import { definePlugin } from "@tansuhq/sdk";

// Toy provider of greeting@1 (docs/contracts/v1.md, Toy contract): proves the
// contract machinery end to end and never ships in a release image (apps/server/Dockerfile).

const DEFAULT_SALUTATION = "Hello";

const salutationOf = (config: Readonly<Record<string, unknown>>) =>
  typeof config.salutation === "string" && config.salutation.trim() !== ""
    ? config.salutation.trim()
    : DEFAULT_SALUTATION;

export default definePlugin({
  setup(api) {
    let salutation = salutationOf(api.config);
    api.on("config.changed", ({ config }) => {
      salutation = salutationOf(config);
    });
    const implementation: ContractImplementation<Greeting> = {
      hello: ({ name }) => ({ text: `${salutation}, ${name}!` }),
    };
    api.provide("greeting@1", implementation);
  },
});
