import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import type { App, PluginManifest } from "obsidian";
import { Events } from "obsidian";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { ReaderApi } from "@zotlit/reader-api";
import { answerConnect, READER_API } from "@zotlit/reader-api";

import { readerHandshake } from "#obsidian/reader-connection/handshake.ts";
import { layerReaderConnection } from "#obsidian/reader-connection/service.ts";
import { readerStatusChanges } from "#obsidian/reader-connection/status.ts";

function readerApi(major: number): ReaderApi {
  return stubService<ReaderApi>("ReaderApi", {
    api: { major, minor: READER_API.minor },
    readerVersion: "2.0.0",
    addExtension: () => () => {},
    onClose: () => () => {},
    routeEmbeds: () => () => {},
    addSourceResolver: () => () => {},
  });
}

const statusPresentation = Effect.fnUntraced(function* (options: {
  readonly installed: boolean;
  readonly answer?: (events: Events) => void;
}) {
  const events = new Events();
  options.answer?.(events);
  const manifests: Record<string, PluginManifest> = options.installed
    ? { "zotlit-reader": stubService<PluginManifest>("PluginManifest", {}) }
    : {};
  const services = yield* Layer.build(
    Layer.merge(
      layerReaderConnection(readerHandshake({ workspace: events }, "zotlit")),
      Layer.succeed(
        ObsidianApp,
        stubService<App>("App", {
          plugins: stubService<App["plugins"]>("App.plugins", {
            plugins: {},
            manifests,
          }),
        }),
      ),
    ),
  );
  const head = yield* Stream.runHead(Stream.unwrap(readerStatusChanges)).pipe(
    Effect.provideContext(services),
  );
  return Option.getOrThrow(head);
});

const answering =
  (major: number) =>
  (events: Events): void => {
    answerConnect(events, new Map([[major, readerApi(major)]]));
  };

it.effect(
  "asks to install ZotLit Reader when Obsidian lists no such plugin",
  () =>
    Effect.gen(function* () {
      const statusPresentationResult = yield* statusPresentation({
        installed: false,
      });
      expect(statusPresentationResult).toBe("install");
    }),
);

it.effect("asks to turn on ZotLit Reader when it is installed but off", () =>
  Effect.gen(function* () {
    const statusPresentationResult = yield* statusPresentation({
      installed: true,
    });
    expect(statusPresentationResult).toBe("turn-on");
  }),
);

it.effect(
  "asks to update ZotLit Reader when the running Reader refuses ZotLit's contract",
  () =>
    Effect.gen(function* () {
      const statusPresentationResult = yield* statusPresentation({
        installed: true,
        answer: answering(READER_API.major - 1),
      });
      expect(statusPresentationResult).toBe("update-reader");
    }),
);

it.effect(
  "asks to update ZotLit when the running Reader offers only a newer contract",
  () =>
    Effect.gen(function* () {
      const statusPresentationResult = yield* statusPresentation({
        installed: true,
        answer: answering(READER_API.major + 1),
      });
      expect(statusPresentationResult).toBe("update-zotlit");
    }),
);

it.effect("says it is connected once the Reader accepts", () =>
  Effect.gen(function* () {
    const statusPresentationResult = yield* statusPresentation({
      installed: true,
      answer: answering(READER_API.major),
    });
    expect(statusPresentationResult).toBe("connected");
  }),
);
