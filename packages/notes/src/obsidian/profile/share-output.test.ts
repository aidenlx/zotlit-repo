import { it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { expect, onTestFinished, vi } from "vitest";

import type { SaveOutcome } from "@zotlit/host-files/obsidian/service.ts";
import {
  HostFileError,
  HostFiles,
} from "@zotlit/host-files/obsidian/service.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { shareOutput } from "./dialogs.ts";

const plan = {
  filename: "zotlit-profile.books.md",
  manifest: {
    id: "Bk3Qn7XvT2Lp" as ProfileId,
  },
};

it.effect("saves the same Profile bytes that it copies to the clipboard", () =>
  Effect.gen(function* () {
    const source = "---\nname: Études\n---\n读书笔记";
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    onTestFinished(() => void vi.unstubAllGlobals());
    const save = vi.fn<HostFiles["Service"]["save"]>(() =>
      Effect.succeed(null),
    );
    const services = Layer.merge(
      testNotifier().layer,
      Layer.mock(HostFiles, { save }),
    );
    for (const destination of ["clipboard", "file"] as const)
      yield* shareOutput({ destination, source }, plan).pipe(
        Effect.provide(services),
      );
    expect(writeText).toHaveBeenCalledExactlyOnceWith(source);
    expect(save).toHaveBeenCalledExactlyOnceWith({
      name: plan.filename,
      type: "text/markdown",
      bytes: new TextEncoder().encode(source),
    });
  }),
);

it.effect.each([
  [
    "names the saved file, not its folder",
    Effect.succeed({ kind: "saved", path: "/home/me/Books.md" }),
    [m.profile_share_saved({ file: "Books.md" })],
  ],
  [
    "names the saved file on Windows",
    Effect.succeed({ kind: "saved", path: "C:\\Users\\me\\Books.md" }),
    [m.profile_share_saved({ file: "Books.md" })],
  ],
  [
    "claims no save after a share sheet",
    Effect.succeed({ kind: "handed-over" }),
    [],
  ],
  ["stays silent after a cancel", Effect.succeed(null), []],
  [
    "tells that the save failed",
    Effect.fail(HostFileError.make({ cause: new Error("disk full") })),
    [m.profile_share_failed()],
  ],
] satisfies [
  string,
  Effect.Effect<SaveOutcome | null, HostFileError>,
  string[],
][])("%s", ([, save, notices]) =>
  Effect.gen(function* () {
    const notifier = testNotifier();
    yield* shareOutput({ destination: "file", source: "text" }, plan).pipe(
      Effect.provide([
        notifier.layer,
        Layer.mock(HostFiles, { save: () => save }),
      ]),
    );
    expect(notifier.notices.flatMap(({ messages }) => messages)).toEqual(
      notices,
    );
  }),
);
