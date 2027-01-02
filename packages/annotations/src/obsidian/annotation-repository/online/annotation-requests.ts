import type {
  ReadAnswer,
  SaveRequest,
  WriteAnswer,
} from "#core/unsent-annotation/answers.ts";
import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import { Effect, Equal } from "effect";

import type {
  ItemDeleted,
  ItemRead,
  ItemWritten,
} from "@zotlit/plugin-services/core/zotero-writes/answers.ts";
import type {
  ZoteroConnection,
  ZoteroReply,
} from "@zotlit/plugin-services/obsidian/zotero-writes/connection.ts";

import { itemCopy } from "./units.ts";
import { writtenObject } from "./written-object.ts";

import { copyOf } from "#core/unsent-annotation/model.ts";

export interface AnnotationRequests {
  read(record: UnsentAnnotation): Effect.Effect<ZoteroReply<ReadAnswer>>;
  save(
    record: UnsentAnnotation,
    request: SaveRequest,
  ): Effect.Effect<ZoteroReply<WriteAnswer>>;
  remove(
    record: UnsentAnnotation,
    version: number,
  ): Effect.Effect<ZoteroReply<WriteAnswer>>;
}

export const annotationRequests = ({
  editKeepsVersion,
  readItem,
  writeItems,
  deleteItem,
}: ZoteroConnection): AnnotationRequests => {
  const notAsRead = Effect.fnUntraced(function* (
    record: UnsentAnnotation,
  ): Effect.fn.Return<ZoteroReply<WriteAnswer> | null> {
    if (!editKeepsVersion) return null;
    const { answer: now, pauseMs } = yield* readItem(record.key);
    if (now.kind !== "item" && now.kind !== "no-item")
      return { answer: writeAnswer(now), pauseMs };
    const isAsRead =
      now.kind === "item" && Equal.equals(itemCopy(now.item), copyOf(record));
    return isAsRead ? null : { answer: { kind: "other-version" }, pauseMs };
  });

  return {
    read: Effect.fnUntraced(function* ({ key }) {
      const { answer, pauseMs } = yield* readItem(key);
      return { answer: readAnswer(answer), pauseMs };
    }),
    save: Effect.fnUntraced(function* (record, request) {
      const changed =
        request.kind === "create" ? null : yield* notAsRead(record);
      if (changed) return changed;
      const { answer, pauseMs } = yield* writeItems(record.attachmentKey, [
        writtenObject(record, request),
      ]);
      return { answer: writeAnswer(answer[0]!), pauseMs };
    }),
    remove: Effect.fnUntraced(function* ({ key, ...record }, version) {
      const changed = yield* notAsRead({ key, ...record });
      if (changed) return changed;
      const { answer, pauseMs } = yield* deleteItem(key, version);
      return { answer: writeAnswer(answer), pauseMs };
    }),
  };
};

function readAnswer(answer: ItemRead): ReadAnswer {
  switch (answer.kind) {
    case "item":
      return { kind: "item", item: itemCopy(answer.item) };
    case "no-answer":
      return { kind: "offline" };
    default:
      return answer;
  }
}

function writeAnswer(answer: ItemWritten | ItemDeleted): WriteAnswer {
  switch (answer.kind) {
    case "missing-reference":
      return { kind: "refused", refusal: { kind: "pdf-not-in-zotero" } };
    case "too-large":
    case "invalid":
      return { kind: "refused", refusal: answer };
    case "unchanged":
    case "other-version":
      return answer;
    default:
      return readAnswer(answer);
  }
}
