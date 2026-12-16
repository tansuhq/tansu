// @tansuhq/sdk/testing: Node only, for a plugin's own tests (docs/plugin-api.md, Testing a plugin).
export {
  createHarness,
  type Harness,
  HarnessContractError,
  type HarnessOptions,
  type HarnessRequestInit,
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
