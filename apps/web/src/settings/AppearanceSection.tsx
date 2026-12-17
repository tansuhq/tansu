import type { ThemePref } from "@tansuhq/ui/spec";
import { useTranslation } from "react-i18next";
import type { CatalogTheme } from "../catalog.ts";
import {
  resolveTheme,
  type ThemeChoice,
  type ThemePrefStore,
  themeChoices,
  themePref,
  useThemePref,
} from "../theme.ts";

/** The pref that stores `id`. */
export const choose = (id: string): ThemePref => ({ version: 1, theme: id });

/** A radio's change handler: the picked theme's id, from the radio's value. */
export const onRadio =
  (onChoose: (id: string) => void) =>
  (event: { currentTarget: { value: string } }): void =>
    onChoose(event.currentTarget.value);

/** Stores the picked theme in `store`; the shell applies it as the store changes. */
export const saveTheme =
  (store: ThemePrefStore) =>
  (id: string): void =>
    void store.save(choose(id));

/** The themes as radio buttons, `current` checked; picking one calls `onChoose` with its id. Pure. */
export function AppearanceView({
  choices,
  current,
  error,
  onChoose,
}: {
  choices: readonly ThemeChoice[];
  current: string;
  error?: string | undefined;
  onChoose: (id: string) => void;
}) {
  const { t } = useTranslation();
  const pick = onRadio(onChoose);
  return (
    <div className="flex flex-col gap-2">
      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm text-text-muted">{t("settings.appearance.theme")}</legend>
        {choices.map((choice) => (
          <label key={choice.id} className="flex items-center gap-2">
            <input type="radio" name="theme" value={choice.id} checked={choice.id === current} onChange={pick} />
            {t(choice.title)}
          </label>
        ))}
      </fieldset>
      {choices.length === 1 ? <p className="text-sm text-text-muted">{t("settings.appearance.only")}</p> : null}
      {error ? (
        <p role="alert" className="text-sm text-bad">
          {t("settings.appearance.failed", { message: error })}
        </p>
      ) : null}
    </div>
  );
}

/** Settings → Appearance: each user's theme, applied at once and stored for them. */
export function AppearanceSection({
  themes,
  store = themePref,
}: {
  themes?: readonly CatalogTheme[] | undefined;
  store?: ThemePrefStore;
}) {
  const { prefs, error } = useThemePref(store);
  const choices = themeChoices(themes);
  return (
    <AppearanceView
      choices={choices}
      current={resolveTheme(prefs, choices).id}
      error={error}
      onChoose={saveTheme(store)}
    />
  );
}
