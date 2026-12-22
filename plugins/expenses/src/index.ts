import { definePlugin } from "@tansuhq/sdk";

// The expenses plugin (ADR 0013): the household's spending, by transaction
// and category. It owns the tables of migrations/; its routes, contracts and
// pages register here as their slices land (docs/roadmap.md, M3).
export default definePlugin({ setup() {} });
