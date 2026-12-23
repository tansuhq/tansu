import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { App } from "./App.tsx";
import { DARK_QUERY, followColourScheme } from "./color-scheme.ts";
import { createI18n, detectLanguage } from "./i18n.ts";
import { registerShellWorker } from "./pwa/register.ts";
import { activeModes } from "./theme.ts";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root is missing from index.html");

const i18n = await createI18n({ language: detectLanguage(navigator.languages) });
const speak = (language: string) => {
  document.documentElement.lang = language;
};
speak(i18n.language);
i18n.on("languageChanged", speak);
followColourScheme(document.documentElement, window.matchMedia(DARK_QUERY), activeModes);

createRoot(root).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <App />
    </I18nextProvider>
  </StrictMode>,
);

registerShellWorker(navigator.serviceWorker, import.meta.env.PROD);
