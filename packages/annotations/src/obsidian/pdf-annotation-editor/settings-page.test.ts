import { expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import type { App, PluginManifest } from "obsidian";
import { Events } from "obsidian";

import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { ReaderApi } from "@zotlit/reader-api";
import { answerConnect } from "@zotlit/reader-api";

import { refuseConnect } from "#__fixtures__/reader-answer.ts";
import { readerHandshake } from "#obsidian/reader-connection/handshake.ts";
import { layerReaderConnection } from "#obsidian/reader-connection/service.ts";
import { readerStatusChanges } from "#obsidian/reader-connection/status.ts";

function readerApi(): ReaderApi {
  return stubService<ReaderApi>("ReaderApi", {
    addExtension: () => () => {},
    onClose: () => () => {},
    routeEmbeds: () => () => {},
    addSourceResolver: () => () => {},
    addressLinks: () => () => {},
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
  "asks to update ZotLit Reader when the running Reader has an older contract",
  () =>
    Effect.gen(function* () {
      const statusPresentationResult = yield* statusPresentation({
        installed: true,
        answer: (events) => refuseConnect(events, "reader"),
      });
      expect(statusPresentationResult).toBe("update-reader");
    }),
);

it.effect(
  "asks to update ZotLit when the running Reader has a newer contract",
  () =>
    Effect.gen(function* () {
      const statusPresentationResult = yield* statusPresentation({
        installed: true,
        answer: (events) => refuseConnect(events, "client"),
      });
      expect(statusPresentationResult).toBe("update-zotlit");
    }),
);

it.effect("says it is connected once the Reader accepts", () =>
  Effect.gen(function* () {
    const statusPresentationResult = yield* statusPresentation({
      installed: true,
      answer: (events) => answerConnect(events, readerApi()),
    });
    expect(statusPresentationResult).toBe("connected");
  }),
);
