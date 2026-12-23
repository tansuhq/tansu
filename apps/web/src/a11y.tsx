import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

// What the keyboard and a screen reader need from the shell: a dialog that
// holds the focus, a page that says its name, a form that shows its mistakes.

type DialogNode = Pick<HTMLDialogElement, "open" | "showModal" | "close" | "focus" | "contains" | "querySelector">;

/** Opens `dialog` over the page, on its first field if it has one; returns what closes it and gives the focus back. */
export function openDialog(dialog: DialogNode | null): (() => void) | undefined {
  if (!dialog) return undefined;
  if (!dialog.open) dialog.showModal();
  dialog.querySelector<HTMLElement>("input, select, textarea")?.focus();
  return () => dialog.close();
}

/** Keeps the focus inside: a step of the dialog that takes the focused button away gives it to the dialog. */
export function holdFocus(dialog: DialogNode | null, focused: Element | null): void {
  if (dialog?.open && !dialog.contains(focused)) dialog.focus();
}

/**
 * A modal dialog over the page, the browser's own: the page behind is inert,
 * and closing it gives the focus back. Escape calls `onClose`; without one
 * the dialog cannot be left yet.
 */
export function Dialog({
  onClose,
  label,
  labelledBy,
  children,
}: {
  onClose?: (() => void) | undefined;
  label?: string;
  labelledBy?: string;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Before the node leaves the page: a dialog removed while open does not give the focus back.
  useLayoutEffect(() => openDialog(dialog.current), []);
  useEffect(() => holdFocus(dialog.current, document.activeElement));
  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      aria-label={label}
      aria-labelledby={labelledBy}
      onCancel={(event) => {
        event.preventDefault();
        onClose?.();
      }}
      className="fixed inset-0 z-10 m-0 flex h-full max-h-none w-full max-w-none items-center justify-center border-0 bg-background/80 p-card font-sans text-text outline-none backdrop:bg-transparent"
    >
      {children}
    </dialog>
  );
}

/** The browser tab's title for a page called `name`. */
export const documentTitle = (name: string, app: string): string => (name && name !== app ? `${name} · ${app}` : app);

/** Names the browser tab after the page: the first thing a screen reader says about it. */
export function usePageTitle(name: string): void {
  const { t } = useTranslation();
  const title = documentTitle(name, t("app.title"));
  useEffect(() => {
    document.title = title;
  }, [title]);
}

type Box<T> = { current: T };

/** Focuses `main` when `pathname` is no longer the `last` one seen. */
export function followPage(last: Box<string>, pathname: string, main: Pick<HTMLElement, "focus"> | null): void {
  if (last.current !== pathname) main?.focus();
  last.current = pathname;
}

/**
 * Moves the focus to the content after each change of page, so the keyboard
 * and a screen reader start where the page does. Not on the first page:
 * there the browser starts from the top, and the link that skips the menu.
 */
export function usePageFocus(main: RefObject<Pick<HTMLElement, "focus"> | null>, pathname: string): void {
  const last = useRef(pathname);
  useEffect(() => followPage(last, pathname, main.current), [main, pathname]);
}

/** Once per submit, focuses the first field at fault; a mistake corrected later moves nothing. */
export function showMistake(
  sent: Box<boolean>,
  form: Pick<HTMLElement, "querySelector"> | null,
  errors: Readonly<Record<string, string>>,
): void {
  if (!sent.current || Object.keys(errors).length === 0) return;
  sent.current = false;
  form?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
}

/** After a refused submit, the focus goes to the first field at fault; returns what the form calls when it is sent. */
export function useInvalidFocus(
  form: RefObject<Pick<HTMLElement, "querySelector"> | null>,
  errors: Readonly<Record<string, string>>,
): () => void {
  const sent = useRef(false);
  useEffect(() => showMistake(sent, form.current, errors), [errors, form]);
  return () => {
    sent.current = true;
  };
}

/** The ids of a field's help and mistake, for the control they are about. */
export const describedBy = (id: string, shown: { help: boolean; error: boolean }): string | undefined =>
  [shown.help ? `${id}-help` : "", shown.error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;

/** A line that a screen reader speaks when it fills: the region is there before its text. */
export function Status({ className, children }: { className: string; children: ReactNode }) {
  return (
    <p role="status" className={children ? className : "sr-only"}>
      {children}
    </p>
  );
}
