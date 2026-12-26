export type LocaleCatalog<
  BaseLocale extends string = string,
  Translated extends string = string,
> = {
  baseLocale: BaseLocale;
  /** The locales other than the base one, each with a Language Pack. */
  translated: readonly Translated[];
};

export function resolveLocale<
  const BaseLocale extends string,
  const Translated extends string,
>(
  language: string,
  { baseLocale, translated }: LocaleCatalog<BaseLocale, Translated>,
  aliases: Readonly<Record<string, NoInfer<BaseLocale | Translated>>>,
): BaseLocale | Translated {
  return (
    translated.find((locale) => locale === language) ??
    aliases[language] ??
    baseLocale
  );
}
