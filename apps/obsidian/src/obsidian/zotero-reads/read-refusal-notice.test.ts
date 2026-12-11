import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { Notice } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { ReadTooLarge } from "@zotlit/zotero-reads/contract/rpc.ts";

import { readRefusalNotice } from "./read-refusal-notice.ts";

it.effect(
  "updates the visible refusal and shows a new notice after dismissal",
  () =>
    Effect.gen(function* () {
      const report = readRefusalNotice();
      const show = (reason: ReadTooLarge["reason"]) =>
        report(ReadTooLarge.make({ reason }));
      const start = Notice.instances.length;
      yield* show("queue");
      const notice = Notice.instances[start]!;
      expect(notice.message).toBe(m.online_library_read_queue_full());
      Object.defineProperty(notice, "containerEl", {
        value: {
          get isConnected() {
            return !notice.hidden;
          },
          toggleClass: () => undefined,
        },
      });
      yield* show("record");
      expect(Notice.instances.length).toBe(start + 1);
      expect(notice.message).toBe(m.online_library_read_large_record());
      notice.hide();
      yield* show("request");
      expect(Notice.instances.length).toBe(start + 2);
      expect(Notice.instances.at(-1)?.message).toBe(
        m.online_library_read_too_large(),
      );
    }),
);
