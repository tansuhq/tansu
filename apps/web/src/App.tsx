import { useTranslation } from "react-i18next";

export function App() {
  const { t, i18n } = useTranslation();
  return (
    <main lang={i18n.language}>
      <h1>{t("app.title")}</h1>
    </main>
  );
}
