import type { SaveRequest } from "#core/unsent-annotation/answers.ts";
import type { ServerCopy } from "#core/unsent-annotation/model.ts";

export interface Zotero {
  readonly version: number;
  readonly item: ServerCopy | null;
  readonly writable: boolean;
  readonly removedBy: "computer" | "device" | null;
}

export type Answer =
  | { readonly kind: "saved"; readonly item: ServerCopy }
  | { readonly kind: "deleted"; readonly version: number }
  | { readonly kind: "stale" }
  | { readonly kind: "refused" };

export const liveItem = ({ item }: Zotero): ServerCopy | null =>
  item && !item.trashed ? item : null;

/**
 * The version rules of zotero-dataserver: `checkJSONObjectVersion` in
 * model/API.inc.php, `checkSingleObjectWriteVersion` in
 * controllers/ApiController.php. A create with no position gets no refusal: the
 * server stores an empty one (`getAnnotationField` in model/Item.inc.php).
 */
export function saveItem(
  zotero: Zotero,
  request: SaveRequest,
): readonly [Zotero, Answer] {
  const { item: before, writable } = zotero;
  if (!writable) return [zotero, { kind: "refused" }];
  const { version: expected, fromTrash } =
    request.kind === "create" ? { version: 0, fromTrash: false } : request;
  if (before ? before.version > expected : expected > 0)
    return [zotero, { kind: "stale" }];
  const version = zotero.version + 1;
  const item = {
    version,
    fields: { ...before?.fields, ...request.fields },
    trashed: !fromTrash && before?.trashed === true,
  };
  const removedBy = item.trashed ? zotero.removedBy : null;
  return [
    { ...zotero, version, item, removedBy },
    { kind: "saved", item },
  ];
}

export function deleteItem(
  zotero: Zotero,
  expected: number,
): readonly [Zotero, Answer] {
  const { item, writable } = zotero;
  if (!writable) return [zotero, { kind: "refused" }];
  if (!item || item.version > expected) return [zotero, { kind: "stale" }];
  const version = zotero.version + 1;
  return [
    { ...zotero, version, item: null, removedBy: "device" },
    { kind: "deleted", version },
  ];
}
