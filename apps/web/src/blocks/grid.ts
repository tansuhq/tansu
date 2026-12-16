import type { Span } from "@tansuhq/ui/spec";

// The 12-column grid of a declarative page (docs/ui/declarative-spec.md,
// page). Class names are written out in full so Tailwind finds them.

const BASE = [
  "col-span-12",
  "col-span-1",
  "col-span-2",
  "col-span-3",
  "col-span-4",
  "col-span-5",
  "col-span-6",
  "col-span-7",
  "col-span-8",
  "col-span-9",
  "col-span-10",
  "col-span-11",
  "col-span-12",
];
const MD = [
  "",
  "md:col-span-1",
  "md:col-span-2",
  "md:col-span-3",
  "md:col-span-4",
  "md:col-span-5",
  "md:col-span-6",
  "md:col-span-7",
  "md:col-span-8",
  "md:col-span-9",
  "md:col-span-10",
  "md:col-span-11",
  "md:col-span-12",
];
const LG = [
  "",
  "lg:col-span-1",
  "lg:col-span-2",
  "lg:col-span-3",
  "lg:col-span-4",
  "lg:col-span-5",
  "lg:col-span-6",
  "lg:col-span-7",
  "lg:col-span-8",
  "lg:col-span-9",
  "lg:col-span-10",
  "lg:col-span-11",
  "lg:col-span-12",
];

export const GRID = "grid grid-cols-12 gap-grid";

/** The column classes for a span: `sm` from the smallest screen up, full width by default. */
export function spanClass(span: Span = {}): string {
  return [BASE[span.sm ?? 0], MD[span.md ?? 0], LG[span.lg ?? 0]].filter(Boolean).join(" ");
}
