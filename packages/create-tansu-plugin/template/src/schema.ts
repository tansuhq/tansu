import { tables } from "@tansuhq/sdk";
import { integer, text } from "drizzle-orm/sqlite-core";

// The Drizzle definition of each table: it mirrors migrations/, which a test
// checks by applying the migrations and reading the columns back.

const table = tables("__PLUGIN_ID__");

export const notes = table("notes", {
  id: integer().primaryKey(),
  text: text().notNull(),
  createdOn: text("created_on").notNull(), // YYYY-MM-DD
});
