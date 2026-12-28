import type { ObsidianOpenableAttachment } from "#core/attachment-open/resolve.ts";
import type { ReaderOutcome } from "#obsidian/attachment-open/open-target.ts";
import type { ReaderOpenOptions } from "#obsidian/pdf-reader/service.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { TFile } from "obsidian";
import { vi } from "vitest";

import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";

import { obsidianAttachmentReader } from "./obsidian-reader.ts";

const ATTACHMENT: ObsidianOpenableAttachment = {
  indexedKey: "ATCH2345",
  label: "Doe 2024.pdf",
  openPath: "papers/Doe 2024.pdf",
  absolutePath: "/vault/papers/Doe 2024.pdf",
};

function vaultWith(file: TFile | null) {
  return Layer.mock(Vault, {
    getFileByPath: (path: string) =>
      Effect.succeed(path === ATTACHMENT.openPath ? file : null),
  });
}

function reader(onOpened = vi.fn<() => void>()) {
  const open = vi.fn(
    (_file: TFile, _options: ReaderOpenOptions): Effect.Effect<ReaderOutcome> =>
      Effect.succeed("opened"),
  );
  return {
    open,
    onOpened,
    made: obsidianAttachmentReader({
      open,
      md5Of: ({ attachmentKey, absolutePath }) =>
        Effect.succeed(`${attachmentKey} ${absolutePath}`),
      onOpened: Effect.sync(() => onOpened()),
    }),
  };
}

it.effect("opens the resolved vault file, naming the Attachment it opens", () =>
  Effect.gen(function* () {
    const file = new TFile();
    const { open, made } = reader();
    const target = yield* made.pipe(Effect.provide(vaultWith(file)));
    const openResult = yield* target.open(ATTACHMENT, false);
    expect(openResult).toBe("opened");
    expect(open.mock.lastCall).toMatchObject([
      file,
      { subpath: "#zt-attachment=ATCH2345", pane: false },
    ]);
  }),
);

it.effect(
  "lands on the page a subpath names, naming the Attachment beside it, and gives the reader the MD5 of its file",
  () =>
    Effect.gen(function* () {
      const file = new TFile();
      const { open, made } = reader();
      const target = yield* made.pipe(Effect.provide(vaultWith(file)));
      yield* target.open({ ...ATTACHMENT, subpath: "#page=7" }, false);
      const [, options] = open.mock.lastCall!;
      expect(options.subpath).toBe("#page=7&zt-attachment=ATCH2345");
      const md5 = yield* Effect.promise(options.md5!);
      expect(md5).toBe(`ATCH2345 ${ATTACHMENT.absolutePath}`);
    }),
);

it.effect(
  "reports a missing file and opens nothing when Obsidian resolves no file for the open path, and leaves onOpened unrun",
  () =>
    Effect.gen(function* () {
      const { open, onOpened, made } = reader();
      const target = yield* made.pipe(Effect.provide(vaultWith(null)));
      const openResult = yield* target.open(ATTACHMENT, false);
      expect(openResult).toBe("file-missing");
      expect(open).not.toHaveBeenCalled();
      expect(onOpened).not.toHaveBeenCalled();
    }),
);
