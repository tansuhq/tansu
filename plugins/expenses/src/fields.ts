import { type FormBody, isId } from "@tansuhq/sdk";
import type { CategoryStore } from "./categories.ts";

const MAX_TEXT = { merchant: 200, description: 1000 };

/** What an expense and a recurring one have in common. */
export type SpendingFields = {
  amount: number;
  categoryId: number;
  merchant: string | null;
  description: string | null;
};

/** The fields of a form that are wrong, each with one of the plugin's `errors.*` messages. */
export function fieldErrors() {
  const fields: Record<string, string> = {};
  return {
    fields,
    add: (field: string, key: string) => {
      fields[field] = `expenses:errors.${key}`;
    },
    any: () => Object.keys(fields).length > 0,
  };
}

/** Reads the shared fields of a write; what is wrong goes to `errors`, and then the values must not be used. */
export async function readSpending(
  body: FormBody,
  { find }: Pick<CategoryStore, "find">,
  errors: ReturnType<typeof fieldErrors>,
): Promise<SpendingFields> {
  const { amount, categoryId } = body;
  const text = (field: keyof typeof MAX_TEXT) => {
    const value = body[field] ?? "";
    if (typeof value !== "string" || value.trim().length > MAX_TEXT[field]) errors.add(field, field);
    return typeof value === "string" ? value.trim() || null : null;
  };
  if (!Number.isSafeInteger(amount)) errors.add("amount", "amount");
  if (!isId(categoryId) || !(await find(categoryId))) errors.add("categoryId", "category");
  return {
    amount: amount as number,
    categoryId: categoryId as number,
    merchant: text("merchant"),
    description: text("description"),
  };
}
