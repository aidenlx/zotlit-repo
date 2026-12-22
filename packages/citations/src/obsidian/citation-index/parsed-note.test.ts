import type { ParseRequest } from "#core/citation-parse/client.ts";
import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TFile } from "obsidian";
import { describe, expect } from "vitest";

import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";

import { readParsedNote } from "./parsed-note.ts";

import { CitationParse } from "#obsidian/citation-parse/service.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";

function note(path: string, mtime: number): TFile {
  const file = new TFile();
  file.path = path;
  file.stat = { ctime: 0, mtime, size: 0 };
  return file;
}

const scanned = (request: ParseRequest) =>
  Effect.succeed({ ...request, record: scanNote(request.text) });

describe("readParsedNote", () => {
  it.effect("reads again when the note changes during the parse", () => {
    const file = note("draft.md", 1);
    const sources = ["@old2020", "@new2024"];
    const reads: string[] = [];
    return Effect.gen(function* () {
      const parsed = yield* readParsedNote(file);
      expect(reads).toEqual(["@old2020", "@new2024"]);
      expect(parsed.source).toBe("@new2024");
    }).pipe(
      Effect.provide([
        Layer.mock(Vault, {
          cachedRead: () =>
            Effect.sync(() => {
              const source = sources[reads.length]!;
              reads.push(source);
              return source;
            }),
        }),
        Layer.mock(CitationParse, {
          parse: (request) => {
            if (reads.length === 1) file.stat = { ...file.stat, mtime: 2 };
            return scanned(request);
          },
        }),
      ]),
    );
  });
});
