import { Effect, Layer } from "effect";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { filterTag, forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { unreadableLibraryText } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";

import { CitekeyEditor } from "./service.ts";

export const layerCitekeyEditorNotices = Layer.effectDiscard(
  Effect.gen(function* () {
    const editor = yield* CitekeyEditor;
    yield* forkEach(
      filterTag(
        editor.events,
        "db-unavailable",
        "citekey-not-found",
        "item-unavailable",
      ),
      (event) => {
        switch (event._tag) {
          case "db-unavailable":
            new BaseNotice(
              unreadableLibraryText(
                event.pack,
                m.notice_citekey_db_unavailable({ citekey: event.citekey }),
              ),
            );
            return;
          case "citekey-not-found":
            new BaseNotice(
              m.notice_citekey_not_found({ citekey: event.citekey }),
            );
            return;
          case "item-unavailable":
            new BaseNotice(
              event.reason === "database"
                ? unreadableLibraryText(
                    event.pack,
                    m.citation_popover_database_unavailable(),
                  )
                : m.citation_popover_item_unavailable(),
            );
            return;
        }
      },
    );
  }),
);
