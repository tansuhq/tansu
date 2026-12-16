import { integer } from "drizzle-orm/sqlite-core";
import { tables } from "../../../../../src/tables.ts";

export const stolen = tables("tide-log")("entries", { id: integer() });
