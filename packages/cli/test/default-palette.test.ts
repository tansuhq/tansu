import { readFileSync } from "node:fs";
import { join } from "node:path";
import { IDENTITY_HUES } from "@tansuhq/ui";
import { describe, expect, it } from "vitest";
import { contrastRatio, parseColour, parseThemeCss } from "../src/theme.ts";

// The default theme's data colours stay apart for everyone, measured: the
// distance between two of them in OKLab (times 100), as they are and as a
// person without red or green cones sees them. Neighbours are the pairs that
// touch in a stack or a pie, the last and the first included.

type Triple = [number, number, number];
type Matrix = [Triple, Triple, Triple];

// Machado, Oliveira and Fernandes (2009), severity 1.0, on linear RGB.
const PROTAN: Matrix = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];
const DEUTAN: Matrix = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];
// Ottosson's OKLab (2020): linear RGB to cone responses, and their cube roots to L, a, b.
const TO_LMS: Matrix = [
  [0.4122214708, 0.5363325363, 0.0514459929],
  [0.2119034982, 0.6806995451, 0.1073969566],
  [0.0883024619, 0.2817188376, 0.6299787005],
];
const TO_LAB: Matrix = [
  [0.2104542553, 0.793617785, -0.0040720468],
  [1.9779984951, -2.428592205, 0.4505937099],
  [0.0259040371, 0.7827717662, -0.808675766],
];

const times = (matrix: Matrix, [x, y, z]: Triple) => matrix.map(([a, b, c]) => a * x + b * y + c * z) as Triple;
const linear = (channel: number) => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const seen = (rgb: Triple, by: Matrix | null) => {
  const clear = rgb.map(linear) as Triple;
  const light = by ? (times(by, clear).map((c) => Math.min(1, Math.max(0, c))) as Triple) : clear;
  return times(TO_LAB, times(TO_LMS, light).map(Math.cbrt) as Triple);
};
const apart = (a: Triple, b: Triple, by: Matrix | null) => {
  const [p, q] = [seen(a, by), seen(b, by)];
  return 100 * Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
};
const deficient = (a: Triple, b: Triple) => Math.min(apart(a, b, PROTAN), apart(a, b, DEUTAN));

const root = join(import.meta.dirname, "..", "..", "..");
const { modes } = parseThemeCss(readFileSync(join(root, "themes", "default", "theme.css"), "utf8"));

describe.each(["light", "dark"] as const)("the default palette, %s", (mode) => {
  const colour = (token: string) => parseColour(modes[mode].get(token) ?? "") as Triple;
  const hues = IDENTITY_HUES.map(colour);

  it("keeps neighbouring identity hues apart, with and without a colour-vision deficiency", () => {
    hues.forEach((hue, i) => {
      const next = hues[(i + 1) % hues.length] as Triple;
      expect(apart(hue, next, null), `id-${i + 1} and the next`).toBeGreaterThanOrEqual(15);
      expect(deficient(hue, next), `id-${i + 1} and the next, deficient`).toBeGreaterThanOrEqual(8);
    });
  });

  it("never gives two items nearly the same colour, whichever they are", () => {
    hues.forEach((hue, i) => {
      for (const other of hues.slice(i + 1)) {
        expect(apart(hue, other, null)).toBeGreaterThanOrEqual(10);
        expect(deficient(hue, other)).toBeGreaterThanOrEqual(6);
      }
    });
  });

  it("keeps good and bad readable as text: a KPI writes its change in them", () => {
    for (const token of ["--color-good", "--color-bad"])
      expect(contrastRatio(colour(token), colour("--color-surface")), token).toBeGreaterThanOrEqual(4.5);
  });

  it("tells good from bad, and the main series from its context", () => {
    expect(deficient(colour("--color-good"), colour("--color-bad"))).toBeGreaterThanOrEqual(8);
    expect(deficient(colour("--color-ink"), colour("--color-neutral"))).toBeGreaterThanOrEqual(15);
  });
});
