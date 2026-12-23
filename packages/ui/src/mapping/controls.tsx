import { type ReactNode, useId } from "react";

// The wizard's form controls, for the pages around it too.

export const CONTROL = "h-control w-full border-hairline bg-surface px-2 text-base text-text";
export const BUTTON = {
  primary:
    "h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50",
  secondary:
    "h-control border-hairline bg-surface px-4 text-text pressable hover:bg-surface-sunken active:opacity-80 disabled:opacity-50",
} as const;

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-grid border-token bg-surface p-card">
      <h2 className="text-sm text-text-muted">{title}</h2>
      {children}
    </section>
  );
}

export function Labelled({ label, help, children }: { label: string; help?: string; children(id: string): ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm">
        {label}
      </label>
      {children(id)}
      {help ? <p className="text-sm text-text-muted">{help}</p> : null}
    </div>
  );
}

export type Option = { value: string; label: string };

export function Choice(props: {
  label: string;
  help?: string;
  value: string;
  options: readonly Option[];
  onChange(value: string): void;
}) {
  const { label, value, options, onChange, ...more } = props;
  return (
    <Labelled label={label} {...more}>
      {(id) => (
        <select id={id} value={value} onChange={(event) => onChange(event.currentTarget.value)} className={CONTROL}>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </Labelled>
  );
}

export function Check(props: { label: string; checked: boolean; onChange(checked: boolean): void }) {
  return (
    <label className="flex h-control cursor-pointer items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(event) => props.onChange(event.currentTarget.checked)}
        className="size-5 shrink-0 accent-primary"
      />
      {props.label}
    </label>
  );
}
