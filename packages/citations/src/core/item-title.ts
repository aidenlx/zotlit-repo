import { FIELD_ALIASES } from "@zotlit/zotero-types";

/** The title of a legal case, a statute or an email has another field name. */
export function titleOrKey({
  key,
  fields,
}: {
  readonly key: string;
  readonly fields: object;
}): string {
  const title = Object.entries(fields).find(
    ([name, value]) => value && (FIELD_ALIASES[name] ?? name) === "title",
  );
  return title ? String(title[1]) : key;
}
