import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type { AnnotationRepository, AnnotationList, AnnotationRecord, AnnotationState, MutationState } from "#obsidian/annotation-repository/service.ts";
import { Effect } from "effect";
import { vi } from "vitest";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { annotationReads } from "#__fixtures__/pdf-annotation-editor.ts";
export function record(
  key: string,
  parentKey: string,
  text: string,
): AnnotationRecord {
  return {
    key,
    parentKey,
    type: "highlight",
    color: "#ffd400",
    comment: null,
    text,
    pageLabel: "1",
    sortIndex: "00000|000000|00000",
    tags: [],
    version: 1,
    lock: null,
    position: { kind: "pdf-rects", pageIndex: 0, rects: [[0, 0, 10, 10]] },
  };
}

export const ALPHA = record("AAAA1111", "PDFAAAAA", "alpha");
export const BETA = record("BBBB2222", "PDFBBBBB", "beta");

export const LISTS: Record<string, AnnotationList> = {
  PDFAAAAA: {
    source: { kind: "zotero-local-api", serverID: "SERVER00000A" },
    annotations: [ALPHA],
  },
  PDFBBBBB: {
    source: {
      kind: "zotero-db",
      database: { userID: 1, localUserKey: "LOCALKEY", serverID: null },
      libraryID: 1,
      libraryRevision: 7,
    },
    annotations: [BETA],
  },
};

const CAPABILITIES: Record<string, EditingCapability> = {
  PDFAAAAA: { kind: "writable" },
  PDFBBBBB: { kind: "authorization-required" },
};


export function repository() {
  const lists = { ...LISTS };
  const capabilities = { ...CAPABILITIES };
  const base = annotationReads();
  const changed = testEvent<string>();
  const mutations = new Map<string, MutationState>();
  const states = new Map<string, Partial<AnnotationState>>();
  const read = vi.fn((key: string) => Effect.succeed(lists[key] ?? null));
  const hold = vi.fn((_keys: Iterable<string>) =>
    Effect.succeed<Disposable>({ [Symbol.dispose]: () => {} }),
  );
  const closeEditor = vi.fn((_field: string, _key: string) =>
    Effect.succeed({ kind: "saved" as const }),
  );
  const api = stubService<
    AnnotationRepository["Service"] & { read: typeof read }
  >("AnnotationRepository", {
    ...base,
    annotationChanged: changed.stream,
    annotationState: (key) =>
      Effect.sync(() => ({
        mutation: mutations.get(key) ?? { kind: "idle" as const },
        unsent: null,
        textDrafts: { comment: null, text: null },
        tagDraft: null,
        hidden: false,
        gone: false,
        ...states.get(key),
      })),
    read,
    hold,
    closeEditor,
    peek: vi.fn((key: string) => {
      const value = lists[key];
      return Effect.succeed(
        value
          ? {
              value,
              status: "fresh" as const,
              settled: Promise.resolve(value),
            }
          : null,
      );
    }),
    refresh: vi.fn((key: string) => Effect.succeed(lists[key] ?? null)),
    capabilityFor: (key: string) => Effect.succeed(capabilities[key]!),
    tagDraftFor: vi.fn(() => Effect.succeed(null)),
  });
  return {
    lists,
    capabilities,
    api,
    hold,
    closeEditor,
    changeAnnotation(key: string, mutation: MutationState) {
      mutations.set(key, mutation);
      changed.emit(key);
    },
    changeState(key: string, state: Partial<AnnotationState>) {
      states.set(key, state);
      changed.emit(key);
    },
    emit(
      event: "annotations-changed" | "capability-changed",
      attachmentKey?: string,
    ): void {
      if (event === "annotations-changed") {
        base.replace(attachmentKey!, lists[attachmentKey!]?.annotations ?? []);
      } else {
        base.setCapability({ kind: "writable" });
      }
    },
  };
}
