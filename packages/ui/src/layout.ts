import { z } from "zod";

// A user's Home layout (M2-17): the widgets they chose, in reading order,
// each with its own size on the 12-column grid. The shell flows them in this
// order, so the order on screen, in the DOM and for the keyboard is the same
// one. Stored per user by the server, which validates it against this schema.

export const MAX_HOME_WIDGETS = 48;

const KEBAB = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

export const HomeItemSchema = z.strictObject({
  plugin: z.string().min(2).max(32).regex(KEBAB),
  widget: z.string().min(1).max(64).regex(KEBAB),
  /** Columns of 12 from the medium breakpoint up; small screens stack at full width. */
  w: z.int().min(1).max(12),
  /** Rows: each is the grid's row height at least, and grows with the content. */
  h: z.int().min(1).max(6),
});
export type HomeItem = z.infer<typeof HomeItemSchema>;

export const HomeLayoutSchema = z
  .strictObject({ version: z.literal(1), items: z.array(HomeItemSchema).max(MAX_HOME_WIDGETS) })
  .check((ctx) => {
    const seen = new Set<string>();
    ctx.value.items.forEach((item, index) => {
      const key = `${item.plugin}/${item.widget}`;
      if (seen.has(key))
        ctx.issues.push({ code: "custom", input: item, path: ["items", index], message: `${key} is on Home twice` });
      seen.add(key);
    });
  });
export type HomeLayout = z.infer<typeof HomeLayoutSchema>;

// A user's sidebar (M2-18): the order they chose and the entries they hid.
// Keys are a nav entry's `plugin/page`, or `group:<key>` for a group. Keys
// the sidebar no longer has are kept, so an entry that comes back returns
// to its place; new entries take their default place.

export const MAX_NAV_KEYS = 500;
const NavKeySchema = z.string().min(1).max(200);

export const NavPrefsSchema = z
  .strictObject({
    version: z.literal(1),
    order: z.array(NavKeySchema).max(MAX_NAV_KEYS),
    hidden: z.array(NavKeySchema).max(MAX_NAV_KEYS),
  })
  .check((ctx) => {
    for (const field of ["order", "hidden"] as const) {
      const list = ctx.value[field];
      list.forEach((key, index) => {
        if (list.indexOf(key) !== index)
          ctx.issues.push({ code: "custom", input: key, path: [field, index], message: `${key} is listed twice` });
      });
    }
  });
export type NavPrefs = z.infer<typeof NavPrefsSchema>;

/**
 * A user's theme (M2-19): the id of an installed theme plugin, or "default"
 * for the one the shell ships. An id no longer installed reads as the default.
 */
export const ThemePrefSchema = z.strictObject({
  version: z.literal(1),
  theme: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
});
export type ThemePref = z.infer<typeof ThemePrefSchema>;
