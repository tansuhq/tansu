import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { describedBy, documentTitle, followPage, holdFocus, openDialog, Status, showMistake } from "../src/a11y.tsx";

// The parts that need no browser; e2e/keyboard.spec.ts drives the rest.

function node(field: { focus: () => void } | null, open = false) {
  const dialog = {
    open,
    showModal: vi.fn(() => {
      dialog.open = true;
    }),
    close: vi.fn(),
    focus: vi.fn(),
    contains: (other: unknown) => other === field,
    querySelector: () => field,
  };
  return dialog;
}

describe("a dialog", () => {
  it("opens on its first field, and closes when it leaves the page", () => {
    const field = { focus: vi.fn() };
    const dialog = node(field);
    const close = openDialog(dialog as never);
    expect(dialog.showModal).toHaveBeenCalledOnce();
    expect(field.focus).toHaveBeenCalledOnce();
    close?.();
    expect(dialog.close).toHaveBeenCalledOnce();
    openDialog(node(null, true) as never);
    expect(openDialog(null)).toBeUndefined();
  });

  it("takes the focus back when the focused button goes away", () => {
    const field = { focus: vi.fn() };
    const dialog = node(field, true);
    holdFocus(dialog as never, field as never);
    expect(dialog.focus).not.toHaveBeenCalled();
    holdFocus(dialog as never, null);
    expect(dialog.focus).toHaveBeenCalledOnce();
  });
});

it("names the tab after the page", () => {
  expect(documentTitle("Expenses", "Tansu")).toBe("Expenses · Tansu");
  expect(documentTitle("", "Tansu")).toBe("Tansu");
});

it("focuses the content when the page changes, and only then", () => {
  const main = { focus: vi.fn() };
  const last = { current: "/" };
  followPage(last, "/", main);
  expect(main.focus).not.toHaveBeenCalled();
  followPage(last, "/settings", main);
  followPage(last, "/settings", main);
  expect(main.focus).toHaveBeenCalledOnce();
  followPage(last, "/", null);
  expect(last.current).toBe("/");
});

it("goes to the first mistake once for each submit", () => {
  const field = { focus: vi.fn() };
  const form = { querySelector: () => field } as never;
  const sent = { current: false };
  showMistake(sent, form, { amount: "validation.required" });
  expect(field.focus).not.toHaveBeenCalled();
  sent.current = true;
  showMistake(sent, form, {});
  showMistake(sent, form, { amount: "validation.required" });
  showMistake(sent, form, { date: "validation.required" });
  expect(field.focus).toHaveBeenCalledOnce();
});

it("ties a field to its help and its mistake", () => {
  expect(describedBy("a", { help: true, error: true })).toBe("a-help a-error");
  expect(describedBy("a", { help: false, error: false })).toBeUndefined();
});

it("keeps the status region on the page while it is empty", () => {
  expect(renderToStaticMarkup(<Status className="x">{null}</Status>)).toBe('<p role="status" class="sr-only"></p>');
  expect(renderToStaticMarkup(<Status className="x">Saved.</Status>)).toBe('<p role="status" class="x">Saved.</p>');
});
