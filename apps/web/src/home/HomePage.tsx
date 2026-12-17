import { useEffect, useReducer } from "react";
import { useTranslation } from "react-i18next";
import { Block } from "../blocks/Blocks.tsx";
import { ScopeContext, usePageScope } from "../blocks/context.ts";
import type { Catalog, CatalogWidget } from "../catalog.ts";
import {
  addFrom,
  type Command,
  cardActions,
  defaultLayout,
  HOME_GRID,
  type HomeAction,
  type HomeEntry,
  type HomeItem,
  type HomeLayout,
  type HomeState,
  homeReducer,
  homeStart,
  itemClass,
  keyOf,
  removeNow,
  resolveHome,
  type Said,
  shownLayout,
  startHome,
  storeHome,
} from "./layout.ts";

// Home (M2-17): the user's widgets in their order and sizes. "Arrange"
// opens an editor on the same grid: buttons, arrow keys (Shift to resize)
// and drag and drop change a draft that Save stores for this user only.

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

const TOOL =
  "h-control min-w-control border-hairline bg-surface px-2 text-sm text-text hover:bg-surface-raised active:opacity-80 disabled:opacity-50";
const LINK = "h-control text-sm text-text underline hover:text-text-muted active:opacity-80 disabled:opacity-50";
const PRIMARY =
  "h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50";

export type Arranging = {
  layout: HomeLayout;
  available: readonly CatalogWidget[];
  saving: boolean;
  error?: string;
  said?: HomeState["said"];
  /** The default layout, for "Reset". */
  reset: HomeLayout;
  change: (layout: HomeLayout, said?: HomeState["said"]) => void;
  save: () => void;
  cancel: () => void;
};

/** Home as shown: the entries in order, and while arranging the tools around them. Pure, for the tests. */
export function HomeView({
  entries,
  arranging,
  onArrange,
  onRemove,
  loading = false,
}: {
  /** True until the saved layout arrives: Home shows its title only, not the default and then a jump. */
  loading?: boolean;
  entries: readonly HomeEntry[];
  arranging: Arranging | null;
  onArrange?: () => void;
  /** Outside arranging: takes a placeholder off Home and saves. */
  onRemove?: (key: string) => void;
}) {
  const { t } = useTranslation();
  const titleOf = (entry: HomeEntry) =>
    entry.kind === "widget" ? t(entry.widget.title) : `${entry.item.plugin}/${entry.item.widget}`;
  return (
    <section className="flex flex-col gap-grid">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="font-display text-2xl">{t("home.title")}</h1>
        {arranging ? null : onArrange ? (
          <button type="button" onClick={onArrange} className={LINK}>
            {t("home.arrange")}
          </button>
        ) : null}
      </div>
      {arranging ? <Toolbar arranging={arranging} /> : null}
      {loading ? (
        <div aria-busy="true" />
      ) : entries.length === 0 ? (
        <p className="text-text-muted">{t(arranging ? "home.emptyArranging" : "home.empty")}</p>
      ) : (
        <ul className={HOME_GRID} aria-label={t("home.title")}>
          {entries.map((entry, index) => (
            <li key={keyOf(entry.item)} className={itemClass(entry.item)}>
              {arranging ? (
                <ArrangeItem
                  entry={entry}
                  index={index}
                  count={entries.length}
                  title={titleOf(entry)}
                  arranging={arranging}
                />
              ) : entry.kind === "widget" ? (
                <Block plugin={entry.widget.plugin} spec={entry.widget.spec} />
              ) : (
                <Missing entry={entry} {...(onRemove ? { onRemove: () => onRemove(keyOf(entry.item)) } : {})} />
              )}
            </li>
          ))}
        </ul>
      )}
      {arranging ? (
        <p role="status" aria-live="polite" className="sr-only">
          {arranging.said ? t(arranging.said.key, arranging.said.values) : ""}
        </p>
      ) : null}
    </section>
  );
}

function Missing({ entry, onRemove }: { entry: HomeEntry & { kind: "missing" }; onRemove?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-full flex-col gap-2 border-token bg-surface p-card text-sm">
      <p className="text-text-muted">{t("home.missing", { widget: `${entry.item.plugin}/${entry.item.widget}` })}</p>
      {entry.reason ? <p className="text-text-muted">{entry.reason}</p> : null}
      {onRemove ? (
        <button type="button" onClick={onRemove} className={LINK}>
          {t("home.remove")}
        </button>
      ) : null}
    </div>
  );
}

function Toolbar({ arranging }: { arranging: Arranging }) {
  const { t } = useTranslation();
  const { layout, available, saving, error, change, save, cancel } = arranging;
  const apply = (next: { layout: HomeLayout; said: Said } | null) => next && change(next.layout, next.said);
  return (
    <div className="flex flex-col gap-2 border-token bg-surface p-card">
      <p id="home-keys" className="text-sm text-text-muted">
        {t("home.help")}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {available.length > 0 ? (
          <label className="flex items-center gap-2 text-sm">
            <span>{t("home.add")}</span>
            <select
              className="h-control border-hairline bg-surface px-2 text-base text-text"
              value=""
              disabled={saving}
              onChange={(event) => apply(addFrom(layout, available, event.target.value, (w) => t(w.title)))}
            >
              <option value="">{t("home.choose")}</option>
              {available.map((widget) => (
                <option key={keyOf(widget)} value={keyOf(widget)}>
                  {t(widget.title)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button type="button" disabled={saving} onClick={save} className={PRIMARY}>
          {t("home.save")}
        </button>
        <button type="button" disabled={saving} onClick={cancel} className={LINK}>
          {t("home.cancel")}
        </button>
        <button type="button" disabled={saving} onClick={() => change(arranging.reset)} className={LINK}>
          {t("home.reset")}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {t("home.failed", { message: error })}
        </p>
      ) : null}
    </div>
  );
}

// Each tool, its step, and when it can act (it is disabled otherwise).
const TOOLS: readonly {
  label: string;
  text: string;
  command: Command;
  shown: (item: HomeItem, index: number, count: number) => boolean;
}[] = [
  { label: "home.earlier", text: "←", command: { move: -1 }, shown: (_, index) => index > 0 },
  { label: "home.later", text: "→", command: { move: 1 }, shown: (_, index, count) => index < count - 1 },
  { label: "home.narrower", text: "−W", command: { dw: -1, dh: 0 }, shown: (item) => item.w > 1 },
  { label: "home.wider", text: "+W", command: { dw: 1, dh: 0 }, shown: (item) => item.w < 12 },
  { label: "home.shorter", text: "−H", command: { dw: 0, dh: -1 }, shown: (item) => item.h > 1 },
  { label: "home.taller", text: "+H", command: { dw: 0, dh: 1 }, shown: (item) => item.h < 6 },
  { label: "home.removeNamed", text: "✕", command: { remove: true }, shown: () => true },
];

const preventDefault = (event: { preventDefault: () => void }) => event.preventDefault();
const focusCard = (key: string) =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-home-key="${CSS.escape(key)}"]`)?.focus());

function ArrangeItem({
  entry,
  index,
  count,
  title,
  arranging,
}: {
  entry: HomeEntry;
  index: number;
  count: number;
  title: string;
  arranging: Arranging;
}) {
  const { t } = useTranslation();
  const { layout, change, saving } = arranging;
  const key = keyOf(entry.item);
  const { w, h } = entry.item;
  const actions = cardActions({ layout, key, title, index, change, focus: focusCard });
  const tools = TOOLS.filter((tool) => tool.shown(entry.item, index, count));
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dragging is a pointer shortcut; the title button and its arrow keys do the same.
    <div
      draggable={!saving}
      onDragStart={(event) => event.dataTransfer.setData("text/plain", key)}
      onDragOver={preventDefault}
      onDrop={(event) => actions.drop(event.dataTransfer.getData("text/plain"))}
      className="flex h-full cursor-move flex-col gap-2 border-token bg-surface p-card"
    >
      <button
        type="button"
        data-home-key={key}
        aria-label={t("home.item", { widget: title, position: index + 1, count, w, h })}
        aria-describedby="home-keys"
        onKeyDown={(event) => actions.key(event.key, event.shiftKey) && event.preventDefault()}
        className="text-start font-medium underline-offset-2 hover:underline"
      >
        {title}
      </button>
      <p className="text-sm text-text-muted">{t("home.size", { w, h })}</p>
      <div className="mt-auto flex flex-wrap gap-1">
        {TOOLS.map((tool) => (
          <button
            key={tool.label}
            type="button"
            disabled={saving || !tools.includes(tool)}
            onClick={() => actions.act(tool.command)}
            className={TOOL}
            aria-label={t(tool.label, { widget: title })}
          >
            {tool.text}
          </button>
        ))}
      </div>
      {entry.kind === "missing" && entry.reason ? <p className="text-sm text-text-muted">{entry.reason}</p> : null}
    </div>
  );
}

/** Loads the saved layout once, then saves through the reducer. Thin: the logic is in layout.ts. */
export function HomePage({ catalog }: { catalog: Pick<Catalog, "widgets" | "disabled"> }) {
  const [state, dispatch] = useReducer(homeReducer, homeStart);
  const scope = usePageScope();
  useEffect(() => startHome(browserFetch, dispatch), []);
  const layout = shownLayout(state, catalog.widgets);
  const { entries, available } = resolveHome(layout, catalog.widgets, catalog.disabled);
  const save = () => state.draft && storeHome(browserFetch, dispatch, state.draft);
  const arranging = homeArranging(state, dispatch, available, defaultLayout(catalog.widgets), save);
  // Until the saved layout arrives, show nothing rather than the default and then a jump.
  if (state.saved === undefined) return <HomeView loading entries={[]} arranging={null} />;
  return (
    <ScopeContext value={scope}>
      <HomeView
        entries={entries}
        arranging={arranging}
        onArrange={() => dispatch({ type: "arrange", current: layout })}
        onRemove={(key) => removeNow(browserFetch, dispatch, layout, key)}
      />
    </ScopeContext>
  );
}

/** The arranging props from the reducer's state, or null outside arranging. */
export function homeArranging(
  state: HomeState,
  dispatch: (action: HomeAction) => void,
  available: readonly CatalogWidget[],
  reset: HomeLayout,
  save: () => void,
): Arranging | null {
  if (!state.draft) return null;
  return {
    layout: state.draft,
    available,
    saving: state.saving,
    ...(state.error ? { error: state.error } : {}),
    ...(state.said ? { said: state.said } : {}),
    reset,
    change: (layout, said) => dispatch({ type: "change", layout, ...(said ? { said } : {}) }),
    save,
    cancel: () => dispatch({ type: "cancel" }),
  };
}
