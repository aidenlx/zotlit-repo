import { it as effectIt } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber } from "effect";
import { describe, expect, it } from "vitest";

import type { SavedWorkbench } from "./model.ts";
import {
  restoreWorkbenchItemBeforeBase,
  restoredStateChanged,
  restoredWorkbenchItem,
  restoredWorkbenchView,
} from "./restore-state.ts";

import { INITIAL_VIEW } from "#obsidian/workbench-ui/index.tsx";

const saved = (value: Partial<SavedWorkbench>): SavedWorkbench => ({
  defaultDraft: false,
  tab: null,
  root: null,
  advanced: null,
  itemIndexedKey: undefined,
  annotationId: undefined,
  partialContext: null,
  partialProfile: null,
  panels: {},
  preview: {},
  citation: {},
  ...value,
});

describe("restoredWorkbenchView", () => {
  it("marks history only when the persisted Workbench state changes", () => {
    const before = { file: "templates/paper.md", tab: "annotation" };
    expect(restoredStateChanged(before, { ...before })).toBe(false);
    expect(restoredStateChanged(before, { ...before, tab: "name" })).toBe(true);
  });

  it.each([
    { tab: "annotation", root: "annotation", advanced: false },
    { tab: "name", root: "filename", advanced: false },
    { tab: "note", root: "annotation", advanced: true },
  ] as const)(
    "keeps $tab context when a launch restores only the file and Item",
    ({ tab, root, advanced }) => {
      const current = { ...INITIAL_VIEW, tab, root, advanced };
      expect(
        restoredWorkbenchView(current, saved({}), {
          kind: "profile",
          defaultProfile: false,
        }),
      ).toBe(current);
    },
  );

  it("ignores an invalid saved tab and derives the root from a valid one", () => {
    const current = {
      ...INITIAL_VIEW,
      tab: "note" as const,
      root: "annotation" as const,
      advanced: true,
    };
    expect(
      restoredWorkbenchView(current, saved({}), {
        kind: "profile",
        defaultProfile: false,
      }),
    ).toBe(current);
    expect(
      restoredWorkbenchView(current, saved({ tab: "name" }), {
        kind: "profile",
        defaultProfile: false,
      }),
    ).toMatchObject({ tab: "name", root: "filename", advanced: true });
  });

  it("restores authoring state and keeps Match unavailable on Default", () => {
    const restored = restoredWorkbenchView(
      INITIAL_VIEW,
      saved({ tab: "annotation", root: "annotation", advanced: true }),
      { kind: "profile", defaultProfile: false },
    );
    expect(restored).toMatchObject({
      tab: "annotation",
      root: "annotation",
      advanced: true,
    });
    expect(
      restoredWorkbenchView(restored, saved({ tab: "match" }), {
        kind: "profile",
        defaultProfile: true,
      }).tab,
    ).toBe("note");
  });
});

describe("restoredWorkbenchItem", () => {
  it("leaves a later selection alone when an older restoration names no Item", () => {
    const current = { id: "0:ABCDEFGH", title: "Chosen later" };
    expect(restoredWorkbenchItem(current, undefined)).toBeUndefined();
    expect(restoredWorkbenchItem(current, current.id)).toBe(current);
    expect(restoredWorkbenchItem(current, null)).toBeNull();
  });

  effectIt.effect(
    "applies an older restoration before the base load so a later Item selection remains",
    () =>
      Effect.gen(function* () {
        let item: { id: string; title: string | null } | null = {
          id: "0:OLDITEM1",
          title: "Old",
        };
        const base = Deferred.makeUnsafe<void>();
        const restoring = yield* Effect.forkChild(
          restoreWorkbenchItemBeforeBase(
            {
              current: item,
              indexedKey: null,
              apply: (restored) => {
                item = restored;
              },
            },
            Deferred.await(base),
          ),
          { startImmediately: true },
        );
        expect(item).toBeNull();
        item = { id: "0:ABCDEFGH", title: "Chosen later" };
        Deferred.doneUnsafe(base, Exit.void);
        yield* Fiber.join(restoring);
        expect(item).toEqual({
          id: "0:ABCDEFGH",
          title: "Chosen later",
        });
      }),
  );
});
