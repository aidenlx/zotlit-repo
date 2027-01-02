import type { WayBlock, WayBlocks } from "#core/paper-details/model.ts";

import type { EditAccess } from "@zotlit/plugin-services/core/library-source/access.ts";
import type { LocalApiState } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

import { libraryWordOf } from "#core/unsent-annotation/delivery.ts";

export type Writer =
  | {
      readonly kind: "local";
      readonly state: LocalApiState;
      readonly isReadOnly: boolean;
    }
  | {
      readonly kind: "online";
      readonly access: EditAccess;
      readonly groupID: number | null;
    };

export type Lookup = {
  readonly state: LocalApiState;
  readonly hasCompanion: boolean;
} | null;

export function wayBlocks(writer: Writer, lookup: Lookup): WayBlocks {
  const write = writeBlock(writer);
  const find = lookupBlock(lookup) ?? (write === "read-only" ? write : null);
  return { recognize: find, identifier: find, existing: write, title: write };
}

function lookupBlock(lookup: Lookup): WayBlock | null {
  if (lookup === null) return "needs-computer";
  if (!lookup.hasCompanion) return "no-companion";
  return isClosed(lookup.state) ? "zotero-closed" : null;
}

function writeBlock(writer: Writer): WayBlock | null {
  if (writer.kind === "online") {
    switch (libraryWordOf(writer.access, writer.groupID)) {
      case "library-read-only":
        return "read-only";
      case "open":
      case "unknown":
        return null;
      default:
        return "no-permission";
    }
  }
  const { state, isReadOnly } = writer;
  if (isClosed(state)) return "zotero-closed";
  const problem = state.kind === "unavailable" ? state.failure.kind : null;
  if (problem === "local-api-disabled") return problem;
  if (problem === "incompatible-zotero") return "zotero-too-old";
  return isReadOnly ? "read-only" : null;
}

const isClosed = (state: LocalApiState) =>
  state.kind === "unavailable" && state.failure.kind === "unreachable";
