import type { Translate } from "@tansuhq/ui/page";
import type { Parameters } from "../parameters.ts";
import type { Changes } from "./ask.ts";
import { addMonths, monthsBetween } from "./months.ts";

// The page's sliders and switches. Each one writes a parameter of the
// question; none of them saves anything.

export type Show = {
  t: Translate;
  money(value: number): string;
  percent(value: number): string;
  month(value: string): string;
  /** A figure another plugin wrote out, such as "5.445%", in the user's own notation. */
  figure(value: string): string;
};

type Common = { name: string; label: string; onChange(value: string): void };

function Slider({
  name,
  label,
  min,
  max,
  step,
  value,
  text,
  onChange,
}: Common & { min: number; max: number; step: number; value: number; text: string }) {
  const id = `fi-${name}`;
  return (
    <div className="flex flex-col">
      <div className="flex items-baseline justify-between gap-2 text-sm">
        <label htmlFor={id}>{label}</label>
        <output htmlFor={id} className="tabular whitespace-nowrap">
          {text}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={Math.min(max, Math.max(min, value))}
        aria-valuetext={text}
        onChange={(event) => onChange(event.currentTarget.value)}
        className="h-control w-full cursor-pointer accent-primary hover:opacity-80 active:opacity-60"
      />
    </div>
  );
}

function Switch({ name, label, checked, onChange }: Common & { checked: boolean }) {
  return (
    <label htmlFor={`fi-${name}`} className="flex h-control cursor-pointer items-center gap-2 text-sm">
      <input
        id={`fi-${name}`}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(String(event.currentTarget.checked))}
        className="size-5 shrink-0 accent-primary hover:opacity-80 active:opacity-60"
      />
      {label}
    </label>
  );
}

const PERCENTS = [
  ["withdrawalRate", 0.02, 0.08],
  ["expenseGrowth", 0, 0.08],
  ["inflation", 0, 0.08],
  ["investmentReturn", 0, 0.12],
  ["fundReturn", 0, 0.08],
] as const;
const AMOUNTS = ["monthlySavings", "incomeAfterWork", "fundContribution"] as const;
const SWITCHES = ["earliestPension", "earlyIncome", "redemption"] as const;
/** How far the sliders of the dates go: forty more years of work, and a simulation of seventy. */
const WORK = 480;
const LIFE = 840;

/** A round step and an end past `value`: what the slider covers of an amount in minor units. */
export function amountScale(value: number, exponent: number): { step: number; bound: number } {
  const unit = 10 ** exponent;
  const step = 10 * unit;
  return { step, bound: Math.max(2_000 * unit, Math.ceil((2 * Math.abs(value)) / (500 * unit)) * 500 * unit) };
}

export function Controls({
  parameters,
  now,
  exponent,
  changes,
  show,
  onChange,
}: {
  parameters: Parameters;
  now: string;
  exponent: number;
  /** What the user moved: shown at once, before the answer comes. */
  changes: Changes;
  show: Show;
  onChange(changes: Changes): void;
}) {
  const { t } = show;
  const set = (name: string) => (value: string) => onChange({ ...changes, [name]: value });
  const label = (name: string) => t(`settings.${name}`);
  const month = (name: "workEnds" | "simulationEnds", reach: number, step: number) => {
    const value = changes[name] ?? parameters[name];
    return (
      <Slider
        name={name}
        label={label(name)}
        min={step}
        max={reach}
        step={step}
        value={value ? monthsBetween(now, value) : step}
        text={value ? show.month(value) : t("page.choose")}
        onChange={(months) => set(name)(addMonths(now, Number(months)))}
      />
    );
  };
  return (
    <div className="flex flex-col gap-2">
      {month("workEnds", WORK, 1)}
      {month("simulationEnds", LIFE, 12)}
      {PERCENTS.map(([name, min, max]) => {
        const value = Number(changes[name] ?? parameters[name]);
        return (
          <Slider
            key={name}
            name={name}
            label={label(name)}
            min={min}
            max={max}
            step={0.001}
            value={value}
            text={show.percent(value)}
            onChange={set(name)}
          />
        );
      })}
      {AMOUNTS.map((name) => {
        const value = Number(changes[name] ?? parameters[name] ?? 0);
        const { step, bound } = amountScale(parameters[name] ?? 0, exponent);
        return (
          <Slider
            key={name}
            name={name}
            label={label(name)}
            min={name === "monthlySavings" && (parameters[name] ?? 0) < 0 ? -bound : 0}
            max={bound}
            step={step}
            value={value}
            text={show.money(value)}
            onChange={set(name)}
          />
        );
      })}
      {SWITCHES.map((name) => (
        <Switch
          key={name}
          name={name}
          label={label(name)}
          checked={changes[name] === undefined ? parameters[name] : changes[name] === "true"}
          onChange={set(name)}
        />
      ))}
    </div>
  );
}
