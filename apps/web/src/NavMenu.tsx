import { iconFor } from "@tansuhq/ui";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { subscribe } from "./routes.ts";

type Browser = Pick<Window, "history" | "addEventListener" | "removeEventListener" | "dispatchEvent">;

/**
 * While the menu is open, Escape and every navigation (back, forward and a
 * link to the current page included) close it and give the focus back to
 * its button: the link that had it is no longer visible. Returns the stop.
 */
export function watchMenu(
  button: RefObject<Pick<HTMLElement, "focus"> | null>,
  close: () => void,
  browser: Browser = window,
): () => void {
  const leave = () => {
    close();
    button.current?.focus();
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.defaultPrevented) leave();
  };
  browser.addEventListener("keydown", onKey);
  const unsubscribe = subscribe(leave, browser);
  return () => {
    browser.removeEventListener("keydown", onKey);
    unsubscribe();
  };
}

/**
 * The brand and what the sidebar holds. Below the medium breakpoint the
 * content is a disclosure, closed at first; from it up, always visible.
 */
export function NavMenu({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => (open ? watchMenu(button, () => setOpen(false)) : undefined), [open]);
  const Icon = iconFor("list");
  return (
    <>
      <div className="flex items-center justify-between gap-2 ps-5 pe-2 py-2 md:pe-5 md:pt-4 md:pb-0">
        <p className="font-display text-lg">{t("app.title")}</p>
        <button
          ref={button}
          type="button"
          aria-expanded={open}
          aria-controls="nav-menu"
          onClick={() => setOpen(!open)}
          className="flex h-control items-center gap-2 px-3 text-sm text-text hover:bg-surface-sunken active:bg-surface-raised md:hidden"
        >
          <Icon aria-hidden="true" className="size-4 shrink-0" />
          {t("nav.menu")}
        </button>
      </div>
      <div id="nav-menu" className={open ? "" : "max-md:hidden"}>
        {children}
      </div>
    </>
  );
}
