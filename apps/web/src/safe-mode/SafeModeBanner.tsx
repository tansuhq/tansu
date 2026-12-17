import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type SafeModeStatus, startSafeMode } from "./status.ts";

const browserFetch = (url: string, init?: RequestInit) => globalThis.fetch(url, init);

/** The admin's banner while the server runs in safe mode: why, what to do, and the last log lines. */
export function SafeModeBannerView({ status }: { status: SafeModeStatus | null }) {
  const { t } = useTranslation();
  if (!status?.active) return null;
  const { change, log } = status;
  return (
    <section role="alert" aria-labelledby="safe-mode-title" className="mb-grid flex flex-col gap-2 border-hairline p-3">
      <h2 id="safe-mode-title" className="text-base text-bad">
        {t("safeMode.title")}
      </h2>
      <p>
        {change
          ? t(change.action === "uninstall" ? "safeMode.afterUninstall" : "safeMode.afterInstall", {
              name: change.package,
              version: change.version,
            })
          : t("safeMode.forced")}
      </p>
      <p>
        {t(change ? "safeMode.fix" : "safeMode.leave")}{" "}
        <a href="/settings/plugins" className="underline hover:text-text-muted">
          {t("safeMode.link")}
        </a>
      </p>
      {log.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm text-text-muted">{t("safeMode.log")}</summary>
          <pre className="max-h-64 overflow-auto bg-surface-sunken p-2 text-xs whitespace-pre-wrap">
            {log.join("\n")}
          </pre>
        </details>
      ) : null}
    </section>
  );
}

/** Asks the server once, for an admin; shows nothing for anyone else or when safe mode is off. */
export function SafeModeBanner({ admin }: { admin: boolean }) {
  const [status, setStatus] = useState<SafeModeStatus | null>(null);
  useEffect(() => (admin ? startSafeMode(browserFetch, setStatus) : undefined), [admin]);
  return <SafeModeBannerView status={status} />;
}
