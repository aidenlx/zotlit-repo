import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Stream } from "effect";
import type { App } from "obsidian";
import { describe } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { LibrarySourceKind } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";

import { libraryView } from "./feature.ts";

import { LibraryViewHost } from "#obsidian/library/host-port.ts";

const group = libraryView.services.find(({ provides }) =>
  provides.includes(LibraryViewHost),
);
if (!group) throw new Error("No service group gives LibraryViewHost");

const hostOn = (active: LibrarySourceKind) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      (
        group.layer as Layer.Layer<
          LibraryViewHost,
          never,
          PluginHost | LibrarySource | Notifier
        >
      ).pipe(
        Layer.provide([
          testPluginHost({
            app: stubService<App>("App", {}),
            manifest: { id: "zotlit" },
          }).layer,
          testNotifier().layer,
          Layer.succeed(
            LibrarySource,
            stubService<LibrarySource["Service"]>("LibrarySource", {
              active,
              viewChanges: Stream.never,
            }),
          ),
        ]),
      ),
    );
    return Context.get(context, LibraryViewHost);
  });

describe("the desktop host of the Library View", () => {
  it.effect("gives a sync action where the online library is the source", () =>
    Effect.gen(function* () {
      const { sync } = yield* hostOn("web-api");
      expect(Option.isSome(sync)).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "gives no sync action where the Zotero database on this computer is the source",
    () =>
      Effect.gen(function* () {
        const { sync } = yield* hostOn("file");
        expect(Option.isNone(sync)).toBe(true);
      }).pipe(Effect.scoped),
  );
});
