import { z } from "zod";
import { defineContract } from "./define.ts";

/**
 * The toy contract of the walking skeleton (docs/contracts/v1.md, Toy
 * contract): no finance plugin uses it, and it never ships in a release image.
 */
export const greeting = defineContract({
  id: "greeting@1",
  kind: "query",
  cardinality: "single",
  methods: {
    hello: {
      input: z.object({ name: z.string().min(1).max(100) }),
      output: z.object({ text: z.string().min(1) }),
    },
  },
});

export type Greeting = typeof greeting;
