import type { DurableAnchor, PdfLocator } from "./anchor.ts";

const AT_DECIMALS = 4;
const PAGE_NUMBER = /^[1-9]\d*$/;
const MD5 = /^[\da-f]{32}$/;

/** `#page=2&exact=…&prefix=…&suffix=…`, or only the page when `exact` is empty. */
export function formatAnchorSubpath({
  exact,
  prefix,
  suffix,
  terms = [],
  hint: { pageIndex, endPageIndex, at, md5 },
}: DurableAnchor<PdfLocator>): string {
  const params = new URLSearchParams({ page: String(pageIndex + 1) });
  if (exact === "") return `#${params.toString()}`;
  params.set("exact", exact);
  if (prefix !== "") params.set("prefix", prefix);
  if (suffix !== "") params.set("suffix", suffix);
  if (endPageIndex !== undefined)
    params.set("end-page", String(endPageIndex + 1));
  if (at !== undefined) params.set("at", String(+at.toFixed(AT_DECIMALS)));
  for (const term of terms) params.append("terms", term);
  if (md5 !== undefined) params.set("md5", md5);
  return `#${params.toString()}`;
}

/** Null for a subpath that names no passage. */
export function parseAnchorSubpath(
  subpath: string,
): DurableAnchor<PdfLocator> | null {
  const params = new URLSearchParams(subpath.replace(/^#/, ""));
  const exact = params.get("exact");
  const page = params.get("page") ?? "";
  if (!exact || !PAGE_NUMBER.test(page)) return null;
  const pageIndex = Number(page) - 1;
  const at = Number(params.get("at") ?? Number.NaN);
  const md5 = params.get("md5") ?? "";
  const terms = params.getAll("terms").filter((term) => term !== "");
  return {
    exact,
    prefix: params.get("prefix") ?? "",
    suffix: params.get("suffix") ?? "",
    ...(terms.length > 0 && { terms }),
    hint: {
      kind: "pdf",
      pageIndex,
      ...(params.get("end-page") === String(pageIndex + 2) && {
        endPageIndex: pageIndex + 1,
      }),
      ...(at >= 0 && at <= 1 && { at }),
      ...(MD5.test(md5) && { md5 }),
    },
  };
}
