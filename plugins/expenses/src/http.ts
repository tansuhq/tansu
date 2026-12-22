import type { RouteContext } from "@tansuhq/sdk";

/** Why a write was refused: `fields` maps a form field to an i18n key. */
export type Refusal =
  | { refused: "invalid"; fields: Record<string, string> }
  | { refused: "stale" }
  | { refused: "missing" }
  | { refused: "read_only" };

/** Marks one field with one of the plugin's `errors.*` messages. */
export const invalid = (field: string, key: string): Refusal => ({
  refused: "invalid",
  fields: { [field]: `expenses:errors.${key}` },
});

export type Body = Record<string, unknown>;
export const readBody = async (c: RouteContext): Promise<Body> => {
  const body: unknown = await c.req.json().catch(() => null);
  return typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Body) : {};
};

export const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
/** The row a write names, or null when `id` or `version` is not one. */
export const versioned = ({ id, version }: Body) => (isId(id) && isId(version) ? { id, version } : null);

export const invalidInput = (c: RouteContext, message: string) =>
  c.json({ error: { code: "invalid_input", message } }, 400);

/** A refusal in the shapes the shell's forms read (docs/ui/declarative-spec.md, form). */
export function refuse(c: RouteContext, refusal: Refusal) {
  switch (refusal.refused) {
    case "invalid":
      return c.json(
        { error: { code: "validation", message: "some fields are not valid", fields: refusal.fields } },
        422,
      );
    case "stale":
      return c.json({ error: { code: "stale_version", message: "the row changed since it was read" } }, 409);
    case "read_only":
      return c.json(
        { error: { code: "read_only", message: "a connector wrote this row: change it at its source" } },
        409,
      );
    case "missing":
      return c.json({ error: { code: "not_found", message: "no such row" } }, 404);
  }
}
