import { FIELD_ALIASES } from "@zotlit/zotero-types";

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
