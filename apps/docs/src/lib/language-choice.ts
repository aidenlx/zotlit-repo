export const LANGUAGE_CHOICE_KEY = "zotlit:language";

export const CHINESE_READER_ATTR = "data-chinese-reader";

/**
 * Runs in the head before the first paint and marks a reader whose first browser
 * language is any Chinese locale, Traditional Chinese included. A saved English
 * choice suppresses the suggestion. A blocked storage read skips only
 * persistence: the language suggestion and the language choice still work.
 */
export const chineseReaderScript = `try{var c;try{c=localStorage.getItem(${JSON.stringify(LANGUAGE_CHOICE_KEY)})}catch(e){}var l=(navigator.languages&&navigator.languages[0])||navigator.language||"";if(c!=="en"&&/^zh(-|$)/i.test(l))document.documentElement.setAttribute(${JSON.stringify(CHINESE_READER_ATTR)},"")}catch(e){}`;

export interface LanguageChoicePage {
  readonly localStorage: { setItem(key: string, value: string): void };
  readonly document: {
    readonly documentElement: { removeAttribute(name: string): void };
  };
}

export function rememberLanguageChoice(
  locale: string,
  page: LanguageChoicePage = globalThis,
) {
  try {
    page.localStorage.setItem(LANGUAGE_CHOICE_KEY, locale);
  } catch {
    // Storage can be blocked (private mode, site data off); the suggestion then returns next visit.
  }
  if (locale === "en")
    page.document.documentElement.removeAttribute(CHINESE_READER_ATTR);
}
