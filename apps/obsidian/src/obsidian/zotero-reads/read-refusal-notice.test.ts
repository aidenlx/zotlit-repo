import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { Notice } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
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

      notice.hide();
      yield* show("request");
      expect(Notice.instances.length).toBe(start + 2);
    }),
);
