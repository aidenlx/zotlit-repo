import { it } from "@effect/vitest";
import { Context, Effect, Exit, Layer, Queue, Scope } from "effect";
import type { App, PluginManifest, ViewState } from "obsidian";
import { TFile, WorkspaceLeaf } from "obsidian";
import type { MockInstance } from "vitest";
import { afterEach, beforeEach, expect, vi } from "vitest";

import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { layerWorkspaceFrom } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { resolverFixture } from "@zotlit/plugin-services/obsidian/attachment-resolver/__fixtures__/attachment-resolver.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import type { ConnectHandlers, ReaderApi } from "@zotlit/reader-api";

import { ATTACHMENT_SOURCE_OWNER } from "./attachment-source.ts";
import { layerZotlitPdfReader, ZotlitPdfReader } from "./service.ts";

import { OPENER_ROWS, VAULT } from "#__fixtures__/attachment-open.ts";
import {
  ConnectionRounds,
  layerReaderConnection,
} from "#obsidian/reader-connection/service.ts";

const READER = "zotlit-pdf";
const ZOTERO_PDF = "attachments/rougier-2014.pdf";
const OTHER_PDF = "pdf-reader-theme.pdf";

let native: MockInstance<WorkspaceLeaf["setViewState"]>;

beforeEach(() => {
  native = vi.spyOn(WorkspaceLeaf.prototype, "setViewState");
});
afterEach(() => {
  vi.restoreAllMocks();
});

const fileAt = (path: string): TFile =>
  Object.assign(new TFile(), { path, extension: "pdf" });

class LeafWorkspace extends MemoryWorkspace {
  override getLeaf(): WorkspaceLeaf {
    return new WorkspaceLeaf();
  }
}

const readerOver = Effect.fnUntraced(function* (prime: boolean) {
  const harness = yield* resolverFixture({
    rows: OPENER_ROWS,
    vaultDir: VAULT,
    prime,
  });
  let handlers: ConnectHandlers | null = null;
  const scope = yield* Scope.make();
  const rounds = yield* Queue.unbounded<string>();
  const routes = new Set<Parameters<ReaderApi["routeEmbeds"]>[0]>();
  const addresses = new Set<Parameters<ReaderApi["addressLinks"]>[0]>();
  const openInReader = vi.fn<ReaderApi["open"]>(async () => "opened");
  const notifier = testNotifier();
  const accept = () => {
    handlers!.onAccept(
      stubService<ReaderApi>("ReaderApi", {
        viewType: READER,
        open: openInReader,
        onClose: () => () => {},
        routeEmbeds: (route) => {
          routes.add(route);
          return () => {
            routes.delete(route);
          };
        },
        addressLinks: (address) => {
          addresses.add(address);
          return () => {
            addresses.delete(address);
          };
        },
      }),
    );
  };
  const context = yield* Layer.build(
    layerZotlitPdfReader.pipe(
      Layer.provideMerge(
        layerReaderConnection((next) => {
          handlers = next;
          return () => {
            handlers = null;
          };
        }),
      ),
      Layer.provideMerge(layerWorkspaceFrom(new LeafWorkspace())),
      Layer.provideMerge(layerDeviceStorageFrom(new MemoryDeviceStorage())),
      Layer.provideMerge(notifier.layer),
      Layer.provideMerge(
        Layer.succeed(
          ObsidianApp,
          stubService<App>("App", {
            plugins: stubService<App["plugins"]>("App.plugins", {
              plugins: {},
              manifests: {
                "zotlit-reader": stubService<PluginManifest>(
                  "PluginManifest",
                  {},
                ),
              },
              enablePluginAndSave: async (id) => {
                if (id === "zotlit-reader") accept();
                return true;
              },
            }),
          }),
        ),
      ),
      Layer.provideMerge(Layer.succeed(AttachmentResolver, harness.service)),
      Layer.provideMerge(
        Layer.mock(Vault, {
          getFileByPath: (path) => Effect.succeed(fileAt(path)),
        }),
      ),
      Layer.provideMerge(
        Layer.succeed(ConnectionRounds, {
          settled: (state) => Queue.offerUnsafe(rounds, state.status),
        }),
      ),
    ),
  ).pipe(Effect.provideService(Scope.Scope, scope));
  const connected = Queue.take(rounds).pipe(
    Effect.repeat({ until: (status) => status === "connected" }),
  );
  const connect = () => Effect.andThen(Effect.sync(accept), connected);
  return {
    connect,
    connected,
    routes,
    addresses,
    openInReader,
    notices: notifier.notices,
    pdfReader: Context.get(context, ZotlitPdfReader),
    close: Scope.close(scope, Exit.void),
  };
});

const shownAs = (file: string) =>
  Effect.promise(async () => {
    await new WorkspaceLeaf().setViewState({
      type: "pdf",
      state: { file },
    } satisfies ViewState);
    return native.mock.calls.at(-1)?.[0].type;
  });

it.effect(
  "opens a Zotero attachment that Obsidian opens by its file in the reader, and keeps another PDF in Obsidian's view",
  () =>
    Effect.gen(function* () {
      const reader = yield* readerOver(true);
      const shownAsResult = yield* shownAs(ZOTERO_PDF);
      expect(shownAsResult).toBe("pdf");

      yield* reader.connect();

      const connectedView = yield* shownAs(ZOTERO_PDF);
      expect(connectedView).toBe(READER);
      const otherView = yield* shownAs(OTHER_PDF);
      expect(otherView).toBe("pdf");
    }),
);

it.effect(
  "waits for the first attachment index before it chooses the view",
  () =>
    Effect.gen(function* () {
      const reader = yield* readerOver(false);
      yield* reader.connect();

      const shownAsResult = yield* shownAs(ZOTERO_PDF);
      expect(shownAsResult).toBe(READER);
    }),
);

it.effect(
  "shows an embed, hover preview or canvas card of a Zotero attachment in the reader while it is connected, and of another PDF in Obsidian's view",
  () =>
    Effect.gen(function* () {
      const reader = yield* readerOver(true);
      expect(reader.routes.size).toBe(0);

      yield* reader.connect();
      const [route] = reader.routes;

      expect(route?.(fileAt(ZOTERO_PDF), "#page=2")).toBe(true);
      expect(route?.(fileAt(OTHER_PDF), "")).toBe(false);
      expect(route?.(fileAt(OTHER_PDF), "#zt-annotation=PUPR5FG5")).toBe(true);

      yield* reader.close;
      expect(reader.routes.size).toBe(0);
    }),
);

it.effect(
  "gives a place in a Zotero attachment an address that opens the ZotLit Reader or, with no passage, Zotero at the page",
  () =>
    Effect.gen(function* () {
      const reader = yield* readerOver(true);
      yield* reader.connect();
      const [address] = reader.addresses;
      const file = fileAt(ZOTERO_PDF);
      const passage = "#page=2&exact=the+river&prefix=in+&suffix=+rises";
      const passageUri = `zotero://open-pdf/library/items/RGRPDF24?page=2&exact=the+river&prefix=in+&suffix=+rises`;
      const source = {
        key: "RGRPDF24",
        name: "a.pdf",
        owner: ATTACHMENT_SOURCE_OWNER,
      };

      expect(address?.({ file }, passage)).toBe(passageUri);
      expect(address?.({ file }, "#page=3&offset=72,700")).toBe(
        `zotero://open-pdf/library/items/RGRPDF24?page=3`,
      );
      expect(address?.({ file: fileAt(OTHER_PDF) }, passage)).toBeNull();
      expect(address?.({ source }, passage)).toBe(passageUri);
      expect(address?.({ source }, "#page=3")).toBeNull();
      expect(
        address?.({ source: { ...source, owner: "other" } }, passage),
      ).toBeNull();

      yield* reader.close;
      expect(reader.addresses.size).toBe(0);
    }),
);

it.effect(
  "turns ZotLit Reader on from the notice, so that the next PDF opens in it",
  () =>
    Effect.gen(function* () {
      const reader = yield* readerOver(true);
      const open = reader.pdfReader.open(fileAt(ZOTERO_PDF), {
        subpath: "",
        pane: "tab",
      });
      yield* open;
      expect(reader.openInReader).not.toHaveBeenCalled();

      noticeContentOf(reader.notices[0]?.messages[0]).actions?.[0]?.run();
      yield* reader.connected;
      yield* open;

      expect(reader.openInReader).toHaveBeenCalledOnce();
      expect(reader.notices).toHaveLength(1);
    }),
);
