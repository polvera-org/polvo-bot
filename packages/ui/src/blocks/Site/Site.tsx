import { createContext, useContext, type HTMLAttributes, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { SITE_STRINGS, type SiteLocale, type SiteStrings } from "./strings.js";

interface SiteLocaleValue {
  locale: SiteLocale;
  strings: SiteStrings;
}

const SiteLocaleContext = createContext<SiteLocaleValue>({
  locale: "en",
  strings: SITE_STRINGS.en,
});

export interface SiteLocaleProviderProps {
  locale: SiteLocale;
  children: ReactNode;
}

/** Sets the language of the blocks' built-in strings ("Closed", weekday names, "Skip to content"…). */
export function SiteLocaleProvider({ locale, children }: SiteLocaleProviderProps) {
  return (
    <SiteLocaleContext.Provider value={{ locale, strings: SITE_STRINGS[locale] }}>
      {children}
    </SiteLocaleContext.Provider>
  );
}

/** Locale + built-in strings for the nearest `SiteLocaleProvider` (English by default). */
export function useSiteLocale(): SiteLocaleValue {
  return useContext(SiteLocaleContext);
}

export interface SiteProps extends HTMLAttributes<HTMLDivElement> {
  locale?: SiteLocale;
}

/**
 * Root of a site page. All block CSS is scoped under `.polvo-site`, so it never leaks into an app
 * that merely imports `@polvo/ui`. Renders `SiteLocaleProvider` for you.
 */
export function Site({ locale = "en", className, ...rest }: SiteProps) {
  return (
    <SiteLocaleProvider locale={locale}>
      <div {...rest} className={cx("polvo-site", className)} />
    </SiteLocaleProvider>
  );
}
