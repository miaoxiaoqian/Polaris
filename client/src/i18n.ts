import { useSyncExternalStore } from "react";
import { UI_CATALOGS } from "./locales/ui-catalogs.js";
import {
  formatPlaceholders,
  localeBcp47,
  localeIntlTag,
  normalizeLocale,
  translateFromCatalogs,
} from "../../src/runtime/locale.js";
import {
  resolveLocalePreference,
  SUPPORTED_LANGUAGES,
  type Locale,
  type LocalePreference,
  type SupportedLocale,
} from "./system-locale.js";

export type { Locale, LocalePreference, SupportedLocale };
export { localeBcp47, localeIntlTag, normalizeLocale, SUPPORTED_LANGUAGES };

export { UI_CATALOGS };

// The first view has a small dictionary in both languages. Keep imports
// separate so the bundler cannot preload an unselected language.
const dictionaries = {
  en: () => import("./locales/en.json"),
  ja: () => import("./locales/ja.json"),
};
const loaded = new Set<SupportedLocale>();
const requests = new Map<SupportedLocale, Promise<void>>();
let workspace = false;

export const catalogError = () => t("无法加载所选语言，请重新打开 Polaris。");

function loadCatalog(language: SupportedLocale) {
  if (language === "zh" || loaded.has(language)) return;
  const existing = requests.get(language);
  if (existing) return existing;
  const pending = dictionaries[language]().then(module => {
    UI_CATALOGS[language] = module.default;
    loaded.add(language);
  }).finally(() => requests.delete(language));
  requests.set(language, pending);
  return pending;
}

// Wait for saved preferences before loading a workspace dictionary. A device
// may be set to Chinese even when its browser defaults to another language.
export function prepareWorkspaceLocale(next: LocalePreference, onFailure: () => void) {
  workspace = true;
  return setLocale(next, onFailure);
}

let preference: LocalePreference = "system";
let locale: SupportedLocale = "zh";
const listeners = new Set<() => void>();

export function getLocale(): SupportedLocale {
  return locale;
}

export function setLocale(next: LocalePreference, onFailure?: () => void): void | Promise<void> {
  preference = next;
  const resolved = resolveLocalePreference(next);
  const pending = workspace && loadCatalog(resolved);
  if (pending) {
    // A slower previous selection must not undo a newer choice.
    return pending.then(() => {
      if (resolveLocalePreference(preference) === resolved) applyLocale(resolved);
    }, () => {
      if (resolveLocalePreference(preference) === resolved) onFailure?.();
    });
  }
  applyLocale(resolved);
}

function applyLocale(resolved: SupportedLocale) {
  const htmlLang = localeBcp47(resolved);
  const changed = resolved !== locale;
  locale = resolved;
  if (typeof document !== "undefined" && document.documentElement && document.documentElement.lang !== htmlLang) {
    document.documentElement.lang = htmlLang;
  }
  if (changed) listeners.forEach((listener) => listener());
}

/** Re-evaluate OS/browser language when "Follow system" is active. */
export function syncSystemLocale(): void {
  if (preference !== "system") return;
  setLocale("system");
}

export function useLocale(): SupportedLocale {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => locale,
  );
}

/**
 * The UI locale to put in a request a Host validates. Hosts up to 1.6.0 accept only
 * "zh" or "en" there and answer 400 otherwise, so any other UI locale (such as "ja")
 * is sent as "en" unless the Host announced REQUEST_LOCALES_CAPABILITY.
 */
export function hostRequestLocale(active: Locale, hostAcceptsLocales: boolean | undefined): Locale {
  const resolved = normalizeLocale(active, "en");
  if (resolved === "zh" || resolved === "en") return resolved;
  return hostAcceptsLocales ? resolved : "en";
}

const BRAND_DISPLAY_RE = /\b(?:TaroBird|TaroCub)\b/g;

/** Only application-owned strings are translated. Bot output stays verbatim. */
export function t(key: string, ...values: (string | number | undefined)[]): string {
  const template = translateFromCatalogs(locale, UI_CATALOGS, key, []).replace(BRAND_DISPLAY_RE, "Polaris");
  return values.length ? formatPlaceholders(template, values) : template;
}

/** App-owned lists use the selected UI locale, leaving each name unchanged. */
export function formatList(items: Iterable<string>): string {
  return new Intl.ListFormat(localeBcp47(locale), { style: "narrow", type: "conjunction" }).format(items);
}

/** Pick the best description for a Hub/engine slash command, falling back to English. */
const COMMAND_I18N_KEYS: Record<string, string> = {
  zh: "zh_cn",
  en: "en_us",
  ja: "ja_jp",
};

export function commandDescription(
  description: { defaultValue?: string; i18n?: Record<string, string | undefined> },
  activeLocale: Locale = locale,
): string {
  const key = COMMAND_I18N_KEYS[normalizeLocale(activeLocale, "en")];
  const i18n = description.i18n;
  if (key && i18n?.[key]) return i18n[key];
  return i18n?.en_us ?? description.defaultValue ?? i18n?.zh_cn ?? "";
}
