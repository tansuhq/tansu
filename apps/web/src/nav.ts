import { MAX_NAV_KEYS, type NavPrefs } from "@tansuhq/ui/spec";

// The sidebar's tree (ADR 0009, Navigation): one nav entry gives a direct
// item; entries that share a `group` key, from any plugin, give a
// collapsible group, and a group holds only items, so the tree is at most
// two levels deep. Everything sorts by weight, lower first, then by title
// in the user's language. Role filtering happens on the server.

/** A nav entry as GET /api/_tansu/ui returns it. */
export type NavEntry = {
  plugin: string;
  page: string;
  title: string;
  icon: string;
  weight: number;
  group?: string;
};

export type NavItem = { kind: "item"; key: string; href: string; title: string; icon: string };
export type NavGroup = { kind: "group"; key: string; title: string; items: NavItem[] };
export type NavNode = NavItem | NavGroup;

export const pageHref = (plugin: string, page: string) =>
  `/p/${encodeURIComponent(plugin)}/${encodeURIComponent(page)}`;

type Weighed<T> = { node: T; weight: number };

export function buildNav(entries: readonly NavEntry[], t: (key: string) => string, language: string): NavNode[] {
  const collator = new Intl.Collator(language);
  const order = <T extends { title: string }>(a: Weighed<T>, b: Weighed<T>) =>
    a.weight - b.weight || collator.compare(a.node.title, b.node.title);

  const item = (entry: NavEntry): Weighed<NavItem> => ({
    weight: entry.weight,
    node: {
      kind: "item",
      key: `${entry.plugin}/${entry.page}`,
      href: pageHref(entry.plugin, entry.page),
      title: t(entry.title),
      icon: entry.icon,
    },
  });

  const top: Weighed<NavNode>[] = [];
  const groups = new Map<string, Weighed<NavItem>[]>();
  for (const entry of entries) {
    if (!entry.group) {
      top.push(item(entry));
      continue;
    }
    const members = groups.get(entry.group) ?? [];
    members.push(item(entry));
    groups.set(entry.group, members);
  }
  for (const [key, members] of groups) {
    members.sort(order);
    const [first] = members;
    if (!first) continue;
    if (members.length === 1) {
      top.push(first);
      continue;
    }
    top.push({ weight: first.weight, node: { kind: "group", key, title: t(key), items: members.map((m) => m.node) } });
  }
  return top.sort(order).map((weighed) => weighed.node);
}

// A user's own sidebar (M2-18): the saved order and hidden keys applied to
// the tree above. Home and Settings are not nodes here, so they can never
// be hidden. Each container (the top level, each group) keeps its saved
// order; an entry the save does not know yet goes right after the entry it
// follows by default, so a new plugin lands where it would have anyway.

export type { NavPrefs };

/** The key a node is saved under: `plugin/page` for an item, `group:<key>` for a group. */
export const navKey = (node: NavNode) => (node.kind === "group" ? `group:${node.key}` : node.key);

/** Orders `defaults` by `saved`, putting each unknown one after its default predecessor. */
export function mergeOrder<T>(defaults: readonly T[], keyOf: (value: T) => string, saved: readonly string[]): T[] {
  const rank = new Map(saved.map((key, index) => [key, index]));
  const result = defaults
    .filter((value) => rank.has(keyOf(value)))
    .sort((a, b) => (rank.get(keyOf(a)) ?? 0) - (rank.get(keyOf(b)) ?? 0));
  defaults.forEach((value, index) => {
    if (rank.has(keyOf(value))) return;
    const before = index > 0 ? defaults[index - 1] : undefined;
    result.splice(before === undefined ? 0 : result.indexOf(before) + 1, 0, value);
  });
  return result;
}

export type ArrangedNav = {
  /** What the sidebar shows. */
  shown: NavNode[];
  /** The whole tree in the user's order, hidden nodes included, for the editor. */
  all: NavNode[];
};

export function arrangeNav(nodes: readonly NavNode[], prefs: NavPrefs | null): ArrangedNav {
  if (!prefs) return { shown: [...nodes], all: [...nodes] };
  const all = mergeOrder(nodes, navKey, prefs.order).map((node) =>
    node.kind === "group" ? { ...node, items: mergeOrder(node.items, navKey, prefs.order) } : node,
  );
  const hidden = new Set(prefs.hidden);
  const shown = all.flatMap((node): NavNode[] => {
    if (hidden.has(navKey(node))) return [];
    if (node.kind === "item") return [node];
    const items = node.items.filter((item) => !hidden.has(item.key));
    return items.length > 0 ? [{ ...node, items }] : [];
  });
  return { shown, all };
}

const flatKeys = (nodes: readonly NavNode[]) =>
  nodes.flatMap((node) => (node.kind === "group" ? [navKey(node), ...node.items.map(navKey)] : [navKey(node)]));

/** Keeps the keys the tree does not have now, so a plugin that comes back finds its place. */
function withGone(order: readonly string[], keys: readonly string[]): string[] {
  const present = new Set(keys);
  const result = [...keys];
  order.forEach((key, index) => {
    if (present.has(key)) return;
    const before = order
      .slice(0, index)
      .reverse()
      .find((candidate) => result.includes(candidate));
    result.splice(before === undefined ? 0 : result.indexOf(before) + 1, 0, key);
  });
  // Past the schema's cap, forget the keys of entries that are gone, oldest first.
  let excess = result.length - MAX_NAV_KEYS;
  return excess > 0 ? result.filter((key) => present.has(key) || excess-- <= 0) : result;
}

/** Moves a node one place up or down inside its container (the top level or its group). */
export function moveNav(all: readonly NavNode[], prefs: NavPrefs | null, key: string, delta: -1 | 1): NavPrefs {
  const swap = <T extends NavNode>(list: readonly T[]): T[] => {
    const from = list.findIndex((node) => navKey(node) === key);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= list.length) return [...list];
    const next = [...list];
    [next[from], next[to]] = [next[to] as T, next[from] as T];
    return next;
  };
  const tree = swap(all).map((node) => (node.kind === "group" ? { ...node, items: swap(node.items) } : node));
  return { version: 1, order: withGone(prefs?.order ?? [], flatKeys(tree)), hidden: [...(prefs?.hidden ?? [])] };
}

/** Hides a node, or shows it again. */
export function toggleNav(prefs: NavPrefs | null, all: readonly NavNode[], key: string): NavPrefs {
  const hidden = prefs?.hidden ?? [];
  return {
    version: 1,
    order: prefs ? [...prefs.order] : flatKeys(all),
    hidden: hidden.includes(key) ? hidden.filter((other) => other !== key) : [...hidden, key],
  };
}
