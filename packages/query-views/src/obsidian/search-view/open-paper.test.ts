import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TFile } from "obsidian";

import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";

import { openNoteOrShow } from "./open-paper.ts";

const PAPER = "PAPR2345";
const NOTE = Object.assign(new TFile(), { path: "Papers/Paper.md" });

describe("openNoteOrShow", () => {
  it.effect.each([
    [
      "opens the literature note of a paper with one",
      [NOTE],
      `open ${NOTE.path}`,
    ],
    ["shows a paper with no note in the Library View", [], `show ${PAPER}`],
  ] as const)("%s", ([, notes, expected]) =>
    Effect.gen(function* () {
      const done: string[] = [];
      const navigation = {
        open: (note: { readonly path: string }) =>
          Effect.sync(() => {
            done.push(`open ${note.path}`);
          }),
      };
      yield* openNoteOrShow(navigation, PAPER, "tab").pipe(
        Effect.provide([
          Layer.mock(NoteIndex, {
            whenIndexed: Effect.void,
            getNotesByItemKey: () => Effect.succeed([...notes]),
          }),
          Layer.mock(ShowInLibrary, {
            show: (indexedKey) =>
              Effect.sync(() => {
                done.push(`show ${indexedKey}`);
              }),
          }),
        ]),
      );
      expect(done).toEqual([expected]);
    }),
  );
});
