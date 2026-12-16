import { iconFor } from "@tansuhq/ui";
import type { MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import type { NavItem, NavNode } from "./nav.ts";
import { followLink } from "./routes.ts";

// Every tappable element has hover: and active: states (docs/theming.md,
// Rules for component authors); the current page wears the chrome accent.
const ROW = "flex h-control items-center gap-2 px-3 text-sm";
const IDLE = "text-text hover:bg-surface-sunken active:bg-surface-raised";
const CURRENT = "bg-primary text-primary-text hover:opacity-90 active:opacity-80";

type LinkProps = { href: string; icon: string; title: string; pathname: string };

function SidebarLink({ href, icon, title, pathname }: LinkProps) {
  const Icon = iconFor(icon);
  // Settings stays current on its sub-pages.
  const current = pathname === href || (href === "/settings" && pathname.startsWith("/settings/"));
  return (
    <a
      href={href}
      onClick={(event: MouseEvent<HTMLAnchorElement>) => followLink(event, href)}
      aria-current={current ? "page" : undefined}
      className={`${ROW} ${current ? CURRENT : IDLE}`}
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      <span className="truncate">{title}</span>
    </a>
  );
}

const itemLink = (item: NavItem, pathname: string) => (
  <li key={item.key}>
    <SidebarLink href={item.href} icon={item.icon} title={item.title} pathname={pathname} />
  </li>
);

/** Home, the plugins' entries, then Settings. A pure component: the nodes come from the shell. */
export function Sidebar({ nodes, pathname, failed }: { nodes: readonly NavNode[]; pathname: string; failed: boolean }) {
  const { t } = useTranslation();
  return (
    <nav aria-label={t("nav.label")} className="flex flex-col gap-2 p-2">
      <ul className="flex flex-col gap-1">
        <li>
          <SidebarLink href="/" icon="home" title={t("nav.home")} pathname={pathname} />
        </li>
        {nodes.map((node) =>
          node.kind === "item" ? (
            itemLink(node, pathname)
          ) : (
            <li key={node.key}>
              <details open={node.items.some((item) => item.href === pathname) || undefined}>
                <summary className={`${ROW} cursor-pointer ${IDLE}`}>{node.title}</summary>
                <ul className="flex flex-col gap-1 ps-4">{node.items.map((item) => itemLink(item, pathname))}</ul>
              </details>
            </li>
          ),
        )}
        <li>
          <SidebarLink href="/settings" icon="settings" title={t("nav.settings")} pathname={pathname} />
        </li>
      </ul>
      {failed ? (
        <p role="status" className="px-3 text-sm text-text-muted">
          {t("nav.failed")}
        </p>
      ) : null}
    </nav>
  );
}
