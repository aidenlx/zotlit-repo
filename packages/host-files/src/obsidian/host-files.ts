import { Effect } from "effect";

import type { FileToSave, HostFileError, SaveOutcome } from "./service.ts";
import { HostFiles } from "./service.ts";

const chooseFile = Effect.fn("HostFiles.choose")((accept: string) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const input = createEl("input", { type: "file" });
      input.accept = accept;
      input.hide();
      activeDocument.body.append(input);
      return input;
    }),
    (input) =>
      Effect.callback<File | null>((resume) => {
        input.addEventListener("change", () =>
          resume(Effect.succeed(input.files?.[0] ?? null)),
        );
        input.addEventListener("cancel", () => resume(Effect.succeed(null)));
        input.click();
      }),
    (input) => Effect.sync(() => input.remove()),
  ),
);

const NOT_IN_A_PORTABLE_FILE_NAME = /[\\/:*?"<>|\p{Cc}]/gu;

export const hostFiles = (
  save: (file: FileToSave) => Effect.Effect<SaveOutcome | null, HostFileError>,
): HostFiles["Service"] =>
  HostFiles.of({
    choose: chooseFile,
    save: Effect.fn("HostFiles.save")((file) =>
      save({
        ...file,
        name: file.name.replaceAll(NOT_IN_A_PORTABLE_FILE_NAME, "_"),
      }),
    ),
  });
