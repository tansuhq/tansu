import type { NavPrefs } from "@tansuhq/ui/spec";
import { useTranslation } from "react-i18next";
import { arrangeNav, moveNav, type NavNode, navKey, toggleNav } from "../nav.ts";
import { navPrefs, useNavPrefs } from "../nav-prefs.ts";

// Settings → Sidebar (M2-18): every user reorders and hides their own
// sidebar entries and groups. Each change shows at once and is saved;
// Home and Settings are not listed, so they cannot be hidden.

const TOOL =
  "h-control min-w-control border-hairline bg-surface px-2 text-sm text-text hover:bg-surface-raised active:opacity-80 disabled:opacity-30";
const LINK = "h-control text-sm text-text underline hover:text-text-muted active:opacity-80";

// Moving a row can move the focused button in the DOM, which drops focus: put
// it back, on the other arrow when this one is now disabled at the end.
const refocus = (id: string, other: string) =>
  requestAnimationFrame(() => {
    const button = document.getElementById(id) as HTMLButtonElement | null;
    (button?.disabled ? document.getElementById(other) : button)?.focus();
  });
const buttonId = (key: string, delta: -1 | 1) => `nav-${delta < 0 ? "up" : "down"}-${key}`;

type EditorProps = {
  all: readonly NavNode[];
  prefs: NavPrefs | null;
  error?: string | undefined;
  onChange: (prefs: NavPrefs | null) => void;
};

/** The editor for the arranged tree `all`. Pure: changes go to `onChange`. */
export function SidebarEditor(props: EditorProps) {
  const { t } = useTranslation();
  return sidebarEditor({ ...props, t: (key, values) => t(key, values ?? {}) });
}

/** The editor's elements, without hooks, so a test can press its controls. */
export function sidebarEditor({
  all,
  prefs,
  error,
  onChange,
  t,
}: EditorProps & { t: (key: string, values?: Record<string, string>) => string }) {
  const hidden = new Set(prefs?.hidden ?? []);
  const row = (node: NavNode, index: number, count: number) => {
    const key = navKey(node);
    const move = (delta: -1 | 1) => {
      onChange(moveNav(all, prefs, key, delta));
      refocus(buttonId(key, delta), buttonId(key, delta === 1 ? -1 : 1));
    };
    return (
      <li key={key} className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-5 accent-primary"
              checked={!hidden.has(key)}
              onChange={() => onChange(toggleNav(prefs, all, key))}
            />
            <span className="truncate">{node.title}</span>
          </label>
          <button
            id={buttonId(key, -1)}
            type="button"
            disabled={index === 0}
            onClick={() => move(-1)}
            className={TOOL}
            aria-label={t("settings.sidebar.up", { entry: node.title })}
          >
            ↑
          </button>
          <button
            id={buttonId(key, 1)}
            type="button"
            disabled={index === count - 1}
            onClick={() => move(1)}
            className={TOOL}
            aria-label={t("settings.sidebar.down", { entry: node.title })}
          >
            ↓
          </button>
        </div>
        {node.kind === "group" ? (
          <ul className="flex flex-col gap-1 ps-6" aria-label={node.title}>
            {node.items.map((item, at) => row(item, at, node.items.length))}
          </ul>
        ) : null}
      </li>
    );
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-text-muted">{t("settings.sidebar.help")}</p>
      {all.length === 0 ? (
        <p className="text-text-muted">{t("settings.sidebar.empty")}</p>
      ) : (
        <ul className="flex max-w-prose flex-col gap-2">{all.map((node, index) => row(node, index, all.length))}</ul>
      )}
      {prefs ? (
        <button type="button" onClick={() => onChange(null)} className={`${LINK} self-start`}>
          {t("settings.sidebar.reset")}
        </button>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {t("settings.sidebar.failed", { message: error })}
        </p>
      ) : null}
    </div>
  );
}

export function SidebarSection({ nodes }: { nodes: readonly NavNode[] }) {
  const { prefs, error } = useNavPrefs();
  return (
    <SidebarEditor
      all={arrangeNav(nodes, prefs).all}
      prefs={prefs}
      error={error}
      onChange={(next) => void navPrefs.save(next)}
    />
  );
}
