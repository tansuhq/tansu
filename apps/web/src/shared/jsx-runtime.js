// Shared with custom pages through the import map (ADR 0023): `react/jsx-runtime`.
// React ships as CommonJS, so each runtime export is named here; a test in
// apps/web/test/shared.test.ts fails when React adds one this file misses.
export { Fragment, jsx, jsxs } from "react/jsx-runtime";
