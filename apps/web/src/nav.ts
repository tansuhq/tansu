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
