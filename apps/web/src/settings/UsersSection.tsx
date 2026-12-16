import { useEffect, useReducer, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SessionUser } from "../auth/client.ts";
import { startUsers, type UsersEvents, type UsersState, usersEvents, usersHandlers, usersReducer } from "./users.ts";

type Role = SessionUser["role"];
const ROLES: readonly Role[] = ["admin", "editor", "viewer"];
const CONTROL = "h-control border-hairline bg-surface px-2 text-base text-text";
const BUTTON = "h-control px-3 text-text underline hover:text-text-muted active:opacity-80 disabled:opacity-50";

/** Settings → Users, as data in and events out. `self` is the signed-in admin, who cannot disable themselves. */
export function UsersView({ state, self, events }: { state: UsersState; self: number; events: UsersEvents }) {
  const { t } = useTranslation();
  const [inviteRole, setInviteRole] = useState<Role>("viewer");
  const on = usersHandlers(events, setInviteRole);
  if (state.phase === "loading")
    return <div aria-busy="true" className="h-control w-1/2 animate-pulse bg-surface-sunken" />;
  if (state.phase === "failed")
    return (
      <p role="alert" className="text-bad">
        {t(`settings.users.errors.${state.code}`, { defaultValue: t("auth.failed") })}
      </p>
    );
  return (
    <div className="flex flex-col gap-grid">
      <table className="w-full max-w-2xl text-start">
        <thead>
          <tr className="text-sm text-text-muted">
            <th className="py-1 text-start font-normal">{t("settings.users.username")}</th>
            <th className="py-1 text-start font-normal">{t("settings.users.role")}</th>
            <th className="py-1 text-start font-normal">{t("settings.users.status")}</th>
          </tr>
        </thead>
        <tbody>
          {state.users.map((user) => (
            <tr key={user.id} className="border-t-hairline">
              <td className="py-1">{user.username}</td>
              <td className="py-1">
                <select
                  aria-label={t("settings.users.roleOf", { name: user.username })}
                  value={user.role}
                  disabled={state.busy}
                  onChange={on.role(user.id)}
                  className={CONTROL}
                >
                  {ROLES.map((role) => (
                    <option key={role} value={role}>
                      {t(`settings.users.roles.${role}`)}
                    </option>
                  ))}
                </select>
              </td>
              <td className="flex items-center gap-2 py-1">
                <span className={user.disabled ? "text-bad" : "text-text-muted"}>
                  {t(user.disabled ? "settings.users.disabled" : "settings.users.active")}
                </span>
                {user.id === self ? null : (
                  <button
                    type="button"
                    disabled={state.busy}
                    onClick={on.toggle(user.id, user.disabled)}
                    className={BUTTON}
                  >
                    {t(user.disabled ? "settings.users.enable" : "settings.users.disable")}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {state.code ? (
        <p role="alert" className="text-sm text-bad">
          {t(`settings.users.errors.${state.code}`, { defaultValue: t("auth.failed") })}
        </p>
      ) : null}
      <form className="flex flex-wrap items-end gap-grid" onSubmit={on.invite(inviteRole)}>
        <div className="flex flex-col gap-1">
          <label htmlFor="invite-role" className="text-sm">
            {t("settings.users.inviteRole")}
          </label>
          <select id="invite-role" value={inviteRole} onChange={on.inviteRole} className={CONTROL}>
            {ROLES.map((role) => (
              <option key={role} value={role}>
                {t(`settings.users.roles.${role}`)}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          disabled={state.busy}
          className="h-control bg-primary px-4 text-primary-text pressable hover:opacity-90 active:opacity-80 disabled:opacity-50"
        >
          {t("settings.users.invite")}
        </button>
      </form>
      {state.invite ? (
        <div className="flex max-w-2xl flex-col gap-1">
          <label htmlFor="invite-link" className="text-sm">
            {t("settings.users.inviteLink", { role: t(`settings.users.roles.${state.invite.role}`) })}
          </label>
          <input
            id="invite-link"
            readOnly
            value={state.invite.link}
            onFocus={on.selectAll}
            className={`${CONTROL} w-full`}
          />
          <p className="text-sm text-text-muted">
            {t("settings.users.inviteExpires", { date: new Date(state.invite.expiresAt).toLocaleString() })}
          </p>
        </div>
      ) : null}
    </div>
  );
}

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

/** Settings → Users: loads the list, then sends each change or invite. */
export function UsersSection({ self }: { self: number }) {
  const [state, dispatch] = useReducer(usersReducer, { phase: "loading" } as UsersState);
  useEffect(() => startUsers(browserFetch, dispatch), []);
  const events = usersEvents(state, dispatch, browserFetch, globalThis.location?.origin ?? "");
  return <UsersView state={state} self={self} events={events} />;
}
