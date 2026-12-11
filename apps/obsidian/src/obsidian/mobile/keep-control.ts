import type { KeepStop } from "@zotlit/plugin-services/core/attachment-file/keep.ts";

/**
 * The Zotero item of the PDF that a source view of ZotLit shows, named from
 * the source key (the indexed attachment key) by the lookup that Open uses.
 *
 * | Kind | Why |
 * |---|---|
 * | `item` | The top-level item of My Library that holds the PDF. |
 * | `group` | A group library: ZotLit Cloud holds My Library only, so the menu of the item has no Keep row either. |
 * | `unnamed` | The replica cannot name the item, so nothing can be kept. |
 */
export type SourceItem =
  | { readonly kind: "item"; readonly itemKey: string }
  | { readonly kind: "group" }
  | { readonly kind: "unnamed" };

/**
 * What the Keep control in the Reader's toolbar shows for the item of the
 * open PDF. It is a function of the item, the kept set and the download of
 * the item, and holds no state of its own, so the control and the menu of a
 * literature note always show the same.
 */
export type KeepControlState =
  | { readonly kind: "unnamed" }
  | { readonly kind: "not-kept"; readonly itemKey: string }
  | { readonly kind: "kept"; readonly itemKey: string }
  | {
      readonly kind: "downloading";
      readonly itemKey: string;
      readonly percent: number;
    }
  | {
      readonly kind: "stopped";
      readonly itemKey: string;
      readonly reason: KeepStop;
    };
