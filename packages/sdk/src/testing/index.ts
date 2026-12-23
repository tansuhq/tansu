// @tansuhq/sdk/testing: Node only, for a plugin's own tests (docs/plugin-api.md, Testing a plugin).
export {
  createHarness,
  type Harness,
  type HarnessOptions,
  type HarnessRequestInit,
  type ScheduledJob,
  TEST_INSTANCE,
  TEST_NOW,
  TEST_USER,
} from "./harness.ts";
export {
  checkTableOwnership,
  type Finding,
  foreignTablesInSource,
  foreignTablesInSql,
  type OwnershipViolation,
} from "./ownership.ts";
export { checkSpecRoutes } from "./spec-routes.ts";
