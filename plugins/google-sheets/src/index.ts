import { definePlugin } from "@tansuhq/sdk";

// The google-sheets connector (ADR 0008). For now it holds the client that
// reads a spreadsheet; signing in and the syncs come with the next slices of M7.
export default definePlugin({ setup() {} });
