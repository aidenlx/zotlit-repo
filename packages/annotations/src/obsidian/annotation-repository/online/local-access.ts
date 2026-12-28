import { DateTime, Effect } from "effect";

import type { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

import type { LocalRows } from "./local-rows.ts";
import type { AttachmentAccess } from "./service.ts";

import { editingCapabilityOf } from "#obsidian/annotation-repository/capability.ts";

export const localEditAccess = (
  api: ZoteroLocalApi["Service"],
  _rows: Pick<LocalRows, "databaseServerID">,
): AttachmentAccess => {
  const capabilityOf = Effect.fnUntraced(function* (
    attachmentKey: string | null,
  ) {
    const state = yield* api.state;
    const writes = yield* api.writeStateFor(attachmentKey);
    const now = yield* DateTime.now;
    return editingCapabilityOf(state, writes, now);
  });
  return {
    capabilityOf,
    capability: capabilityOf(null),
    changes: api.capabilityChanges,
    check: api.probe,
  };
};
