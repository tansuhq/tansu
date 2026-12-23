import { useReducer, useState } from "react";
import { useTranslation } from "react-i18next";
import { type FormState, formHandlers, formReducer, submitPassword } from "../auth/client.ts";

const CONTROL = "h-control border-hairline bg-surface px-2 text-base text-text";
const PRIMARY =
  "h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

export type PasswordForm = { current: string; password: string };
const EMPTY: FormState<PasswordForm> = { values: { current: "", password: "" }, busy: false, fields: {} };

/** Settings → Account's password form, as data in and events out. */
export function PasswordView({
  username,
  state,
  onChange,
  onSubmit,
}: {
  /** Not shown: it tells a password manager whose password this is. */
  username: string;
  state: FormState<PasswordForm>;
  onChange: (name: keyof PasswordForm, value: string) => void;
  onSubmit: (event: { preventDefault(): void }) => void;
}) {
  const { t } = useTranslation();
  const { values, fields, busy, code } = state;
  const field = (name: keyof PasswordForm, label: string, autoComplete: string, help?: string) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`account-${name}`} className="text-sm text-text-muted">
        {label}
      </label>
      <input
        id={`account-${name}`}
        name={name}
        type="password"
        required
        autoComplete={autoComplete}
        value={values[name]}
        disabled={busy}
        aria-invalid={fields[name] ? true : undefined}
        aria-describedby={fields[name] ? `account-${name}-error` : undefined}
        onChange={(event) => onChange(name, event.target.value)}
        className={CONTROL}
      />
      {help ? <p className="text-sm text-text-muted">{help}</p> : null}
      {fields[name] ? (
        <p id={`account-${name}-error`} role="alert" className="text-sm text-bad">
          {t(`settings.password.errors.${fields[name]}`)}
        </p>
      ) : null}
    </div>
  );
  return (
    <form onSubmit={onSubmit} className="flex max-w-md flex-col gap-grid">
      <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
      {field("current", t("settings.password.current"), "current-password")}
      {field("password", t("settings.password.next"), "new-password", t("settings.password.nextHelp"))}
      <button type="submit" disabled={busy} className={`${PRIMARY} self-start`}>
        {t(busy ? "settings.password.changing" : "settings.password.change")}
      </button>
      {code ? (
        <p role="alert" className="text-sm text-bad">
          {t(`settings.password.errors.${code}`, { defaultValue: t("auth.failed") })}
        </p>
      ) : null}
    </form>
  );
}

function PasswordFields({ username, changed }: { username: string; changed: () => void }) {
  const [state, dispatch] = useReducer(formReducer<PasswordForm>, EMPTY);
  const send = (values: PasswordForm) => submitPassword(browserFetch, values.current, values.password);
  return <PasswordView username={username} state={state} {...formHandlers(state, dispatch, send, changed)} />;
}

/** Changes the user's own password; the form starts empty again after a change. */
export function PasswordSection({ username, changed }: { username: string; changed: () => void }) {
  const { t } = useTranslation();
  const [changes, setChanges] = useState(0);
  return (
    <>
      <PasswordFields
        key={changes}
        username={username}
        changed={() => {
          setChanges((count) => count + 1);
          changed();
        }}
      />
      {changes > 0 ? <p role="status">{t("settings.password.changed")}</p> : null}
    </>
  );
}
