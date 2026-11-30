import { Effect } from "effect";
import type { TFile } from "obsidian";

import type { UpdateResult } from "@zotlit/notes/desktop/note-feature/operations.ts";
import { plainNoteError } from "@zotlit/notes/obsidian/note-feature/errors.ts";

import type { OriginatingNoteUpdateOutcome } from "./feedback.ts";
import { OriginatingNoteUpdateError } from "./feedback.ts";
import type { OriginatingNote } from "./model.ts";

export interface OriginatingNoteHost<R> {
  origin(): OriginatingNote | null;
  template(): TFile | null;
  source(): string;
  revision(): number;
  readonly save: Effect.Effect<void, unknown, R>;
  getFileByPath(path: string): Effect.Effect<TFile | null, never, R>;
  read(file: TFile): Effect.Effect<string, unknown, R>;
  waitUntilSettled(timeout: number): Effect.Effect<string, never, R>;
  updateNote(
    file: TFile,
    options: {
      indexedKey: string;
      scope: "full";
      profile: OriginatingNote["profile"];
      beforeWrite(): void;
    },
  ): Effect.Effect<UpdateResult, unknown, R>;
  runSync<A>(effect: Effect.Effect<A, never, R>): A;
}

export function updateOriginatingNote<R>(
  host: OriginatingNoteHost<R>,
): Effect.Effect<OriginatingNoteUpdateOutcome, OriginatingNoteUpdateError, R> {
  return Effect.gen(function* () {
    const origin = host.origin();
    if (!origin) return { outcome: "no-target" } as const;
    const name = origin.file.basename;

    const available = Effect.gen(function* () {
      return (
        host.origin() === origin &&
        host.template() === origin.template &&
        (yield* host.getFileByPath(origin.file.path)) === origin.file
      );
    });
    if (!(yield* available)) return { outcome: "unavailable", name } as const;
    const saved = Effect.gen(function* () {
      const file = host.template();
      return file !== null && (yield* host.read(file)) === host.source();
    }).pipe(
      Effect.catch((error) =>
        Effect.logError("Failed to read the saved template").pipe(
          Effect.annotateLogs({ error }),
          Effect.as(false),
        ),
      ),
    );
    const written = yield* host.save.pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logError("Failed to save template before note update").pipe(
          Effect.annotateLogs({ error }),
          Effect.as(false),
        ),
      ),
    );
    if (!written || !(yield* saved))
      return { outcome: "save-failed", name } as const;
    const revision = host.revision();
    const settled = yield* host.waitUntilSettled(10_000);
    if (settled !== "settled") return { outcome: "not-ready", name } as const;
    if (!(yield* saved)) return { outcome: "save-failed", name } as const;
    const refusal = Effect.gen(function* () {
      if (!(yield* available)) return { outcome: "unavailable", name } as const;
      return host.revision() !== revision
        ? ({ outcome: "not-ready", name } as const)
        : null;
    });
    const before = yield* refusal;
    if (before) return before;
    return yield* host
      .updateNote(origin.file, {
        indexedKey: origin.indexedKey,
        scope: "full",
        profile: origin.profile,
        beforeWrite: () => {
          if (host.runSync(refusal))
            throw new Error("The originating note moved on");
        },
      })
      .pipe(
        Effect.map((result): OriginatingNoteUpdateOutcome =>
          result.diagnostic?.code === "literature-note-key-changed"
            ? { outcome: "unavailable", name }
            : {
                outcome: result.diagnostic ? "refused" : "updated",
                name,
                result,
              },
        ),
        Effect.catch((error) =>
          Effect.filterOrFail(
            refusal,
            (refused) => refused !== null,
            () =>
              new OriginatingNoteUpdateError({
                note: name,
                cause: plainNoteError(error),
              }),
          ),
        ),
      );
  });
}
