import { type ChangeEvent, type FormEvent, type ReactNode, useEffect, useReducer, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useInvalidFocus, usePageTitle } from "../a11y.tsx";
import {
  amountSample,
  currencyOptions,
  expiredTicket,
  type FormState,
  formHandlers,
  formReducer,
  passTicket,
  type SessionUser,
  type SetupForm,
  type Submitted,
  setupDefaults,
  submitInvite,
  submitLogin,
  submitSetup,
  submitTotpStep,
} from "./client.ts";
import { type PasskeyLogin, passkeyLoginClick, startPasskeyLogin, type WebAuthn } from "./passkeys.ts";
import { browserWebAuthn } from "./webauthn.ts";

// The two pages a visitor without a session sees: first-boot setup, while
// no admin exists, and login. Text inputs are 16px so iOS does not zoom.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
const browserFetch: Fetch = (url, init) => globalThis.fetch(url, init);

const CONTROL = "h-control w-full border-hairline bg-surface px-2 text-base text-text";
const BUTTON =
  "h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50";
const SECONDARY =
  "h-control border-hairline bg-surface px-4 text-text pressable hover:bg-surface-sunken active:opacity-80 disabled:opacity-50";

function Field({
  name,
  label,
  error,
  help,
  children,
}: {
  name: string;
  label: string;
  error?: string | undefined;
  help?: string | undefined;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={name} className="text-sm">
        {label}
      </label>
      {children}
      {help ? <p className="text-sm text-text-muted">{help}</p> : null}
      {error ? (
        <p id={`${name}-error`} role="alert" className="text-sm text-bad">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function Card({ title, intro, children }: { title: string; intro?: string; children: ReactNode }) {
  usePageTitle(title);
  return (
    <main className="flex min-h-dvh items-start justify-center bg-background p-card font-sans text-text md:items-center">
      <section className="flex w-full max-w-md flex-col gap-grid bg-surface p-card">
        <h1 className="font-display text-2xl">{title}</h1>
        {intro ? <p className="text-text-muted">{intro}</p> : null}
        {children}
      </section>
    </main>
  );
}

type View<T> = {
  state: FormState<T>;
  onChange: (name: keyof T, value: string) => void;
  onSubmit: (event: FormEvent) => void;
};

type Change<T> = (name: keyof T, value: string) => void;

/** The input's change handler for field `name`. */
const changeOf =
  <T,>(onChange: Change<T>, name: keyof T) =>
  (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    onChange(name, event.target.value);

/** Setup, as data in and events out. */
export function SetupView({ state, onChange, onSubmit, askCode = false }: View<SetupForm> & { askCode?: boolean }) {
  const { t, i18n } = useTranslation();
  const { values, fields, busy, code } = state;
  const form = useRef<HTMLFormElement>(null);
  const sent = useInvalidFocus(form, fields as Record<string, string>);
  const error = (name: keyof SetupForm) => (fields[name] ? t(`setup.errors.${fields[name]}`) : undefined);
  const input = (name: keyof SetupForm, type = "text", autoComplete?: string) => (
    <input
      id={name}
      name={name}
      type={type}
      required
      autoComplete={autoComplete}
      value={values[name]}
      aria-invalid={fields[name] ? true : undefined}
      aria-describedby={fields[name] ? `${name}-error` : undefined}
      onChange={changeOf(onChange, name)}
      className={CONTROL}
    />
  );
  const sample = amountSample(values.numberLocale, values.baseCurrency || "EUR");
  return (
    <Card title={t("setup.title")} intro={t("setup.intro")}>
      <form
        ref={form}
        noValidate
        onSubmit={(event) => {
          sent();
          onSubmit(event);
        }}
        className="flex flex-col gap-grid"
      >
        {askCode ? (
          <Field name="code" label={t("setup.code")} help={t("setup.codeHelp")} error={error("code")}>
            {input("code", "text", "off")}
          </Field>
        ) : null}
        <Field name="username" label={t("setup.username")} error={error("username")}>
          {input("username", "text", "username")}
        </Field>
        <Field name="password" label={t("setup.password")} help={t("setup.passwordHelp")} error={error("password")}>
          {input("password", "password", "new-password")}
        </Field>
        <Field
          name="baseCurrency"
          label={t("setup.currency")}
          help={t("setup.currencyHelp")}
          error={error("baseCurrency")}
        >
          <select
            id="baseCurrency"
            name="baseCurrency"
            required
            value={values.baseCurrency}
            onChange={changeOf(onChange, "baseCurrency")}
            className={CONTROL}
          >
            <option value="">{t("settings.choose")}</option>
            {currencyOptions(i18n.language).map(({ code: currency, label }) => (
              <option key={currency} value={currency}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field name="language" label={t("setup.language")} error={error("language")}>
          <select
            id="language"
            name="language"
            value={values.language}
            onChange={changeOf(onChange, "language")}
            className={CONTROL}
          >
            <option value="en">English</option>
            <option value="it">Italiano</option>
          </select>
        </Field>
        <Field
          name="numberLocale"
          label={t("setup.numberLocale")}
          help={sample ? t("setup.numberLocaleHelp", { sample }) : undefined}
          error={error("numberLocale")}
        >
          {input("numberLocale")}
        </Field>
        <Field name="timeZone" label={t("setup.timeZone")} help={t("setup.timeZoneHelp")} error={error("timeZone")}>
          {input("timeZone")}
        </Field>
        {code ? (
          <p role="alert" className="text-sm text-bad">
            {t(`setup.errors.${code}`, { defaultValue: t("auth.failed") })}
          </p>
        ) : null}
        <button type="submit" disabled={busy} className={BUTTON}>
          {t(busy ? "setup.creating" : "setup.create")}
        </button>
      </form>
    </Card>
  );
}

export type LoginForm = { username: string; password: string };

/** Login, as data in and events out; `passkey` adds the passkey button when passkeys are on. */
export function LoginView({
  state,
  onChange,
  onSubmit,
  passkey,
}: View<LoginForm> & { passkey?: { state: PasskeyLogin; onClick: () => void } }) {
  const { t } = useTranslation();
  const { values, busy, code } = state;
  const key = passkey?.state.phase === "ready" ? passkey.state : null;
  return (
    <Card title={t("login.title")}>
      <form onSubmit={onSubmit} className="flex flex-col gap-grid">
        <Field name="username" label={t("login.username")}>
          <input
            id="username"
            name="username"
            type="text"
            required
            autoComplete="username"
            value={values.username}
            onChange={changeOf(onChange, "username")}
            className={CONTROL}
          />
        </Field>
        <Field name="password" label={t("login.password")}>
          <input
            id="password"
            name="password"
            type="password"
            required
            autoComplete="current-password"
            value={values.password}
            onChange={changeOf(onChange, "password")}
            className={CONTROL}
          />
        </Field>
        {code ? (
          <p role="alert" className="text-sm text-bad">
            {t(`login.errors.${code}`, { defaultValue: t("auth.failed") })}
          </p>
        ) : null}
        <button type="submit" disabled={busy} className={BUTTON}>
          {t(busy ? "login.signingIn" : "login.signIn")}
        </button>
      </form>
      {key && passkey ? (
        <div className="flex flex-col gap-grid">
          <p className="text-center text-sm text-text-muted">{t("login.passkey.or")}</p>
          <button type="button" disabled={key.busy || busy} onClick={passkey.onClick} className={SECONDARY}>
            {t(key.busy ? "login.passkey.signingIn" : "login.passkey.signIn")}
          </button>
          {key.code ? (
            <p role="alert" className="text-sm text-bad">
              {t(`login.passkey.errors.${key.code}`, { defaultValue: t("auth.failed") })}
            </p>
          ) : null}
        </div>
      ) : null}
    </Card>
  );
}

export type CodeForm = { code: string };

/** The login's second step with TOTP on: a code from the app, or a recovery code. */
export function TotpStepView({ state, onChange, onSubmit, onBack }: View<CodeForm> & { onBack: () => void }) {
  const { t } = useTranslation();
  const { values, busy, code } = state;
  return (
    <Card title={t("login.totp.title")} intro={t("login.totp.intro")}>
      <form onSubmit={onSubmit} className="flex flex-col gap-grid">
        <Field name="code" label={t("login.totp.code")}>
          <input
            id="code"
            name="code"
            type="text"
            required
            autoComplete="one-time-code"
            spellCheck={false}
            maxLength={64}
            value={values.code}
            onChange={changeOf(onChange, "code")}
            className={CONTROL}
          />
        </Field>
        {code ? (
          <p role="alert" className="text-sm text-bad">
            {t(`login.totp.errors.${code}`, { defaultValue: t("auth.failed") })}
          </p>
        ) : null}
        <button type="submit" disabled={busy} className={BUTTON}>
          {t(busy ? "login.signingIn" : "login.totp.verify")}
        </button>
        <button type="button" onClick={onBack} className="text-sm text-text underline hover:text-text-muted">
          {t("login.totp.back")}
        </button>
      </form>
    </Card>
  );
}

/** Accepting an invite, as data in and events out: the invitee picks a username and a password. */
export function InviteView({ state, onChange, onSubmit }: View<LoginForm>) {
  const { t } = useTranslation();
  const { values, busy, code } = state;
  return (
    <Card title={t("invite.title")} intro={t("invite.intro")}>
      <form onSubmit={onSubmit} className="flex flex-col gap-grid">
        <Field name="username" label={t("login.username")}>
          <input
            id="username"
            name="username"
            type="text"
            required
            autoComplete="username"
            value={values.username}
            onChange={changeOf(onChange, "username")}
            className={CONTROL}
          />
        </Field>
        <Field name="password" label={t("login.password")} help={t("setup.passwordHelp")}>
          <input
            id="password"
            name="password"
            type="password"
            required
            autoComplete="new-password"
            value={values.password}
            onChange={changeOf(onChange, "password")}
            className={CONTROL}
          />
        </Field>
        {code ? (
          <p role="alert" className="text-sm text-bad">
            {t(`invite.errors.${code}`, { defaultValue: t("auth.failed") })}
          </p>
        ) : null}
        <button type="submit" disabled={busy} className={BUTTON}>
          {t(busy ? "invite.joining" : "invite.join")}
        </button>
      </form>
    </Card>
  );
}

/** Wires a form's reducer to a view; `send` posts the values, `signedIn` takes the user on success. */
function useForm<T>(
  initial: T,
  send: (values: T) => Promise<Submitted>,
  signedIn: (user: SessionUser) => void,
): View<T> {
  const [state, dispatch] = useReducer(formReducer<T>, { values: initial, busy: false, fields: {} });
  return { state, ...formHandlers(state, dispatch, send, signedIn) };
}

export function SetupPage({
  signedIn,
  askCode = false,
  fetch = browserFetch,
}: {
  signedIn: (user: SessionUser) => void;
  askCode?: boolean;
  fetch?: Fetch;
}) {
  const initial = setupDefaults({
    languages: globalThis.navigator?.languages ?? [],
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  return <SetupView askCode={askCode} {...useForm(initial, (values) => submitSetup(fetch, values), signedIn)} />;
}

export function LoginPage({
  signedIn,
  fetch = browserFetch,
  webauthn = browserWebAuthn,
}: {
  signedIn: (user: SessionUser) => void;
  fetch?: Fetch;
  webauthn?: WebAuthn;
}) {
  const [ticket, setTicket] = useState<string | null>(null);
  const view = useForm<LoginForm>(
    { username: "", password: "" },
    (values) => submitLogin(fetch, values.username, values.password).then((result) => passTicket(result, setTicket)),
    signedIn,
  );
  const [key, setKey] = useState<PasskeyLogin>({ phase: "hidden" });
  useEffect(() => startPasskeyLogin(fetch, webauthn, setKey), [fetch, webauthn]);
  const onClick = () => passkeyLoginClick(key, setKey, fetch, webauthn, signedIn);
  if (ticket !== null)
    return <TotpStep ticket={ticket} fetch={fetch} signedIn={signedIn} back={() => setTicket(null)} />;
  return <LoginView {...view} passkey={{ state: key, onClick }} />;
}

function TotpStep({
  ticket,
  fetch,
  signedIn,
  back,
}: {
  ticket: string;
  fetch: Fetch;
  signedIn: (user: SessionUser) => void;
  back: () => void;
}) {
  const view = useForm<CodeForm>(
    { code: "" },
    (values) => submitTotpStep(fetch, ticket, values.code).then((result) => expiredTicket(result, back)),
    signedIn,
  );
  return <TotpStepView {...view} onBack={back} />;
}

export function InvitePage({
  token,
  signedIn,
  fetch = browserFetch,
}: {
  token: string;
  signedIn: (user: SessionUser) => void;
  fetch?: Fetch;
}) {
  const view = useForm<LoginForm>(
    { username: "", password: "" },
    (values) => submitInvite(fetch, token, values.username, values.password),
    signedIn,
  );
  return <InviteView {...view} />;
}
