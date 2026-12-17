// The settings-schema dialect (docs/plugin-api.md, Configuration): JSON
// Schema draft 2020-12, cut down to what the generated settings form can
// render, plus `x-tansu-*` hints. `checkConfigSchema` refuses everything
// else, so a schema that passes always gets a working form.

export type ConfigRole = "viewer" | "editor" | "admin";
export const CONFIG_WIDGETS = ["money", "percent", "textarea", "password", "select", "month"] as const;
export type ConfigWidget = (typeof CONFIG_WIDGETS)[number];
export const STRING_FORMATS = ["date", "month", "uri"] as const;

/** A field of the dialect, as the form generator reads it. */
export type ConfigFieldSchema = {
  type: "string" | "integer" | "number" | "boolean" | "array" | "object";
  title?: string;
  description?: string;
  default?: unknown;
  enum?: (string | number)[];
  format?: (typeof STRING_FORMATS)[number];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  items?: ConfigFieldSchema;
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, ConfigFieldSchema>;
  required?: string[];
  additionalProperties?: false;
  "x-tansu-label"?: string;
  "x-tansu-help"?: string;
  "x-tansu-order"?: number;
  "x-tansu-widget"?: ConfigWidget;
  "x-tansu-role"?: ConfigRole;
  /** A write-only top-level string: the settings API says whether it is set, never what it is (M2-14). */
  "x-tansu-secret"?: true;
};
export type ConfigSchema = ConfigFieldSchema & { type: "object"; properties: Record<string, ConfigFieldSchema> };

export type SchemaProblem = { path: string; message: string };

const COMMON = new Set([
  "type",
  "title",
  "description",
  "default",
  "x-tansu-label",
  "x-tansu-help",
  "x-tansu-order",
  "x-tansu-widget",
  "x-tansu-role",
]);
const BY_TYPE: Record<ConfigFieldSchema["type"], Set<string>> = {
  string: new Set(["enum", "format", "minLength", "maxLength", "pattern"]),
  integer: new Set(["enum", "minimum", "maximum"]),
  number: new Set(["enum", "minimum", "maximum"]),
  boolean: new Set(),
  array: new Set(["items", "minItems", "maxItems"]),
  object: new Set(["properties", "required", "additionalProperties"]),
};
const WIDGETS_FOR: Record<ConfigWidget, ConfigFieldSchema["type"][]> = {
  money: ["integer"],
  percent: ["number"],
  textarea: ["string"],
  password: ["string"],
  select: ["string", "integer", "number"],
  month: ["string"],
};
const I18N_KEY = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*):[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;
const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isNumber = (value: unknown) => typeof value === "number" && Number.isFinite(value);

function checkField(schema: unknown, path: string, nested: boolean, problems: SchemaProblem[]): void {
  const at = (message: string, where = path): void => {
    problems.push({ path: where || "(root)", message });
  };
  if (!isRecord(schema)) {
    at("a field schema is an object");
    return;
  }
  const type = schema.type as ConfigFieldSchema["type"];
  if (typeof type !== "string" || !(type in BY_TYPE)) {
    at("type is one of string, integer, number, boolean, array, object");
    return;
  }
  for (const key of Object.keys(schema)) {
    if (key === "x-tansu-secret") {
      if (schema[key] !== true) at("x-tansu-secret is true or absent");
      else if (type !== "string" || nested || path.includes(".")) at("x-tansu-secret marks a top-level string field");
      else if (schema.default !== undefined) at("a secret has no default: the schema is public");
    } else if (key === "$schema" && path === "") continue;
    else if (!COMMON.has(key) && !BY_TYPE[type].has(key)) at(`${key} is not supported for a ${type} field`);
  }
  for (const key of ["x-tansu-label", "x-tansu-help"] as const)
    if (schema[key] !== undefined && (typeof schema[key] !== "string" || !I18N_KEY.test(schema[key])))
      at(`${key} is an i18n key, <plugin id>:<path>`);
  if (schema["x-tansu-order"] !== undefined && !Number.isInteger(schema["x-tansu-order"]))
    at("x-tansu-order is an integer");
  const widget = schema["x-tansu-widget"];
  if (widget !== undefined) {
    if (!CONFIG_WIDGETS.includes(widget as ConfigWidget)) at(`x-tansu-widget is one of ${CONFIG_WIDGETS.join(", ")}`);
    else if (!WIDGETS_FOR[widget as ConfigWidget].includes(type)) at(`x-tansu-widget ${widget} does not fit a ${type}`);
    else if (widget === "select" && !Array.isArray(schema.enum)) at("x-tansu-widget select needs an enum");
  }
  const role = schema["x-tansu-role"];
  if (role !== undefined && role !== "viewer" && role !== "editor" && role !== "admin")
    at("x-tansu-role is viewer, editor or admin");
  if (schema.enum !== undefined) {
    const values = schema.enum;
    const fits = (v: unknown) =>
      type === "string" ? typeof v === "string" : type === "integer" ? Number.isInteger(v) : isNumber(v);
    if (!Array.isArray(values) || values.length === 0 || !values.every(fits))
      at(`enum is a non-empty list of ${type} values`);
  }
  if (schema.format !== undefined && !STRING_FORMATS.includes(schema.format as (typeof STRING_FORMATS)[number]))
    at(`format is one of ${STRING_FORMATS.join(", ")}`);
  for (const key of ["minimum", "maximum"] as const)
    if (schema[key] !== undefined && !isNumber(schema[key])) at(`${key} is a number`);
  for (const key of ["minLength", "maxLength", "minItems", "maxItems"] as const)
    if (schema[key] !== undefined && !(Number.isInteger(schema[key]) && (schema[key] as number) >= 0))
      at(`${key} is a non-negative integer`);
  if (schema.pattern !== undefined) {
    try {
      new RegExp(schema.pattern as string, "u");
    } catch {
      at("pattern is a valid regular expression");
    }
  }
  if ((type === "array" || type === "object") && nested) {
    at("an array or an object holds strings, numbers and booleans only");
    return;
  }
  if (type === "array") {
    if (schema.items === undefined) {
      at("an array names its items");
      return;
    }
    checkField(schema.items, `${path}[]`, true, problems);
  }
  if (type === "object") {
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== false)
      at("additionalProperties may only be false");
    const properties = schema.properties;
    if (!isRecord(properties)) {
      at("an object lists its properties");
      return;
    }
    for (const [name, field] of Object.entries(properties)) {
      const child = path ? `${path}.${name}` : name;
      if (!NAME.test(name)) at("a property name is a letter followed by letters, digits or _", child);
      checkField(field, child, path !== "", problems);
    }
    const required = schema.required;
    if (
      required !== undefined &&
      (!Array.isArray(required) || !required.every((n) => typeof n === "string" && n in properties))
    )
      at("required lists names of this object's properties");
  }
}

/** Every way `schema` leaves the dialect; empty when the form generator can render it. */
export function checkConfigSchema(schema: unknown): SchemaProblem[] {
  const problems: SchemaProblem[] = [];
  if (!isRecord(schema) || schema.type !== "object")
    return [{ path: "(root)", message: 'the root is "type": "object"' }];
  checkField(schema, "", false, problems);
  return problems;
}

const RANK: Record<ConfigRole, number> = { viewer: 0, editor: 1, admin: 2 };

/** The names of the top-level fields marked `x-tansu-secret`. */
export const secretFields = (schema: ConfigSchema): string[] =>
  Object.entries(schema.properties).flatMap(([name, field]) => (field["x-tansu-secret"] === true ? [name] : []));

/** The schema cut to the top-level fields `role` may see (`x-tansu-role`, default admin). */
export function visibleConfigSchema(schema: ConfigSchema, role: ConfigRole): ConfigSchema {
  const properties = Object.fromEntries(
    Object.entries(schema.properties).filter(([, field]) => RANK[role] >= RANK[field["x-tansu-role"] ?? "admin"]),
  );
  const required = schema.required?.filter((name) => name in properties);
  return { ...schema, properties, ...(required ? { required } : {}) };
}
