import { Effect } from "effect";

import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ReadTooLarge } from "@zotlit/zotero-reads/contract/rpc.ts";

export function readRefusalNotice() {
  let visible: BaseNotice | undefined;
  const messages = {
    record: m.online_library_read_large_record,
    queue: m.online_library_read_queue_full,
    request: m.online_library_read_too_large,
  };
  return (error: ReadTooLarge) =>
    Effect.sync(() => {
      const text = messages[error.reason]();
      if (visible?.containerEl.isConnected) visible.setMessage(text);
      else visible = new BaseNotice(text);
    });
}
