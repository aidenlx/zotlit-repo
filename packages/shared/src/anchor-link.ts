import type { DurableAnchor, PdfLocator } from "./anchor.ts";

export const AT_DECIMALS = 2;
const PAGE_NUMBER = /^[1-9]\d*$/;
const MD5_CHARACTERS = 8;
const HEXADECIMAL = /^[\da-f]+$/;

/** `#page=2&exact=…&prefix=…&suffix=…`, or only the page when `exact` is empty. */
export function formatAnchorSubpath({
  exact,
  prefix,
  suffix,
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
  if (md5 !== undefined) params.set("md5", md5.slice(0, MD5_CHARACTERS));
  return `#${params.toString()}`;
}

const ENCODED_NON_ASCII = /(?:%[89A-F][\dA-F])+/gu;

export const formatReadableAnchorSubpath = (
  anchor: DurableAnchor<PdfLocator>,
): string =>
  formatAnchorSubpath(anchor).replaceAll(ENCODED_NON_ASCII, (codes) =>
    decodeURIComponent(codes),
  );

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
  return {
    exact,
    prefix: params.get("prefix") ?? "",
    suffix: params.get("suffix") ?? "",
    hint: {
      kind: "pdf",
      pageIndex,
      ...(params.get("end-page") === String(pageIndex + 2) && {
        endPageIndex: pageIndex + 1,
      }),
      ...(at >= 0 && at <= 1 && { at }),
      ...(md5.length === MD5_CHARACTERS && HEXADECIMAL.test(md5) && { md5 }),
    },
  };
}
