export interface LegacyArrival {
  key: string;
  isZh: boolean;
  v1Src: string;
}

/**
 * The redirect from a v1 page adds `from=v1` and `src`; a locale hint alone shows
 * no notice. `src` must be a path, because the caller appends it to the fixed
 * archive origin. `isZh` keeps the original archive locale when the reader chooses
 * the English edition of the new page. The prerender has no arrival query, so the
 * caller reads the location after hydration. A dismissal is for one arrival URL
 * and stays in memory: a reload shows the notice again.
 */
export function legacyArrival(
  { pathname, searchStr }: { pathname: string; searchStr: string },
  dismissed: string | null,
): LegacyArrival | null {
  const params = new URLSearchParams(searchStr);
  const src = params.get("src");
  const v1Src =
    params.get("from") === "v1" && src?.startsWith("/") && !src.startsWith("//")
      ? src
      : null;
  const key = pathname + searchStr;

  return v1Src && key !== dismissed
    ? { key, isZh: params.get("lang") === "zh-CN", v1Src }
    : null;
}
