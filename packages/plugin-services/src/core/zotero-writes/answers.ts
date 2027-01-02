import type {
  AnnotationCreate,
  Item,
  ItemChange,
  PaperDraft,
  WriteResult,
} from "@zotlit/zotero-api";

export type ZoteroUserID = number;
export type LocalServerID = string;
export type Target = ZoteroUserID | LocalServerID;

export type ItemWrite = AnnotationCreate | PaperDraft | ItemChange;

export type RequestFailure =
  | { readonly kind: "forbidden" }
  | { readonly kind: "busy" }
  | { readonly kind: "failed" }
  | { readonly kind: "no-answer" };

export type ItemRead =
  | { readonly kind: "item"; readonly item: Item }
  | { readonly kind: "no-item"; readonly libraryVersion: number }
  | RequestFailure;

export type WriteFailure =
  | RequestFailure
  | { readonly kind: "other-version" }
  | { readonly kind: "missing-reference" }
  | { readonly kind: "too-large" }
  | { readonly kind: "invalid"; readonly message: string };

export type ItemWritten =
  | { readonly kind: "item"; readonly item: Item }
  | { readonly kind: "unchanged" }
  | WriteFailure;

export type ItemDeleted =
  | { readonly kind: "no-item"; readonly libraryVersion: number }
  | WriteFailure;

export type SettingRead =
  | {
      readonly kind: "setting";
      /** `null` and version 0 while Zotero has no such setting. */
      readonly value: unknown;
      readonly version: number;
    }
  | RequestFailure;

export type SettingWritten = { readonly kind: "written" } | WriteFailure;

export const NO_SETTING: SettingRead = {
  kind: "setting",
  value: null,
  version: 0,
};

export const itemsWritten = (
  { successful, failed }: typeof WriteResult.Type,
  count: number,
): readonly ItemWritten[] =>
  Array.from({ length: count }, (_, index) => {
    if (successful[index]) return { kind: "item", item: successful[index] };
    return failed[index] ? itemRefusal(failed[index]) : { kind: "unchanged" };
  });

function itemRefusal({
  code,
  message,
}: {
  readonly code: number;
  readonly message: string;
}): WriteFailure {
  switch (code) {
    case 403:
      return { kind: "forbidden" };
    case 404:
    case 412:
      return { kind: "other-version" };
    case 409:
      return { kind: "missing-reference" };
    case 413:
      return { kind: "too-large" };
    default:
      return code < 500
        ? { kind: "invalid", message: withoutEntities(message) }
        : { kind: "failed" };
  }
}

const ENTITIES = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&amp;": "&",
};
/** zotero.org escapes the message of an object for HTML. */
const withoutEntities = (message: string) =>
  message.replaceAll(
    /&(?:lt|gt|quot|amp);/g,
    (entity) => ENTITIES[entity as keyof typeof ENTITIES],
  );
