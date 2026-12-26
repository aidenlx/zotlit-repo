import { it as effectIt } from "@effect/vitest";
import {
  Cause,
  Context,
  Effect,
  Exit,
  FileSystem,
  ManagedRuntime,
} from "effect";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { App, Command, Plugin } from "obsidian";
import { TFile } from "obsidian";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { nodeFileSystem } from "@zotlit/citations/__fixtures__/pandoc/file-effects.ts";
import { FILTER_SOURCE } from "@zotlit/citations/core/pandoc/filter/__fixtures__.ts";
import { openPandocExportModal } from "@zotlit/citations/desktop/pandoc-export/modal.ts";
import {
  exportWithCitations,
  registerPandocExport,
} from "@zotlit/citations/desktop/pandoc-export/register.ts";
import type {
  PandocExportDeps,
  PandocExportOutcome,
} from "@zotlit/citations/desktop/pandoc-export/register.ts";
import { PandocFilter } from "@zotlit/citations/desktop/pandoc/filter-source.ts";
import { CitationLookup } from "@zotlit/citations/obsidian/citation-index/lookup-service.ts";
import { CitationParse } from "@zotlit/citations/obsidian/citation-parse/service.ts";
import type {
  CitationEngine,
  PreparedDocument,
  RenderRequest,
} from "@zotlit/citations/obsidian/pandoc/engine.ts";
import { ProfileStyles } from "@zotlit/citations/obsidian/pandoc/profile-styles.ts";
import {
  PANDOC_ENGINE,
  PandocEngine,
} from "@zotlit/citations/obsidian/pandoc/service.ts";
import { scanNote } from "@zotlit/citations/worker/citation-index/scan-note.ts";
import { profileReader } from "@zotlit/notes/__fixtures__/profile/reader.ts";
import type { ProfileFixtureSettings as Settings } from "@zotlit/notes/__fixtures__/profile/reader.ts";
import type { ResolvedLiteratureNoteProfileBindings } from "@zotlit/notes/obsidian/profile/bindings.ts";
import { defaultProfileStyle } from "@zotlit/notes/obsidian/profile/profile-styles.ts";
import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
// @vitest-environment happy-dom
import {
  ButtonComponent,
  DropdownComponent,
  Modal,
  settingsOf,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { NoticeMessage } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { fixedLoad } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { PACKS } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import {
  acceptedPins,
  packBinary,
  packDevice,
  packFile,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import { PackEntryRefused } from "@zotlit/plugin-services/obsidian/managed-binary/pack-entry.ts";
import { packStatusSentence } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";
import { anyOf } from "@zotlit/shared/__fixtures__/matchers";
import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { defaults } from "#obsidian/settings/schema.ts";

const exportRun = { unload: false };
let dataDir: string;
const BASE_PATH = "/vault";
const NOTE_STYLE = {
  id: "http://www.zotero.org/styles/note-numbered",
  title: "Note numbered",
};
const VAULT_STYLE = {
  id: "http://www.zotero.org/styles/vault-prose",
  title: "Vault prose",
};
const styleXml = ({ id, title }: { id: string; title: string }) =>
  `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
  <info>
    <title>${title}</title>
    <id>${id}</id>
    <updated>2020-01-01T00:00:00+00:00</updated>
  </info>
  <citation><layout><text variable="citation-number"/></layout></citation>
  <bibliography><layout><text variable="title"/></layout></bibliography>
</style>`;
const MISSING_STYLE_ID = "http://www.zotero.org/styles/missing-profile-style";
const PROFILE_ID = "Aa1Bb2Cc3Dd4" as ProfileId;

interface VaultOptions {
  fileSystem?: FileSystem.FileSystem;
  note?: Record<string, unknown>;
  settings?: Partial<Settings> &
    Pick<
      Partial<ResolvedLiteratureNoteProfileBindings>,
      "citation.references-style"
    >;
  engineStarts?: boolean;
  filter?: PackBinaryRefusal | null;
  engine?: PandocEngine["Service"];
  basePath?: string;
}

function openVault({
  note,
  settings = {},
  engineStarts = true,
  filter = null,
  engine,
  basePath = BASE_PATH,
  fileSystem = nodeFileSystem,
}: VaultOptions = {}) {
  const file = markdownFile("draft.md");
  const frontmatter = note ?? {};
  const getEngine = vi.fn(() => Promise.resolve({}));
  const rendered: RenderRequest[] = [];
  const prepared: PreparedDocument = {
    citedIds: [],
    withCitedIds: () => prepared,
  };
  let command: Command | undefined;
  const {
    ["citation.references-style"]: referencesStyle,
    ...persistedSettings
  } = settings;
  const resolvedSettings: Settings = {
    ...defaults,
    ...persistedSettings,
    "note.default-profile": {
      ...defaults["note.default-profile"],
      ...persistedSettings["note.default-profile"],
      bindings: {
        ...defaults["note.default-profile"].bindings,
        ...persistedSettings["note.default-profile"]?.bindings,
        ...(referencesStyle === undefined
          ? {}
          : { "citation.references-style": referencesStyle }),
      },
    },
  };

  const reader = profileReader(resolvedSettings, {
    getFileCache: () => ({ frontmatter }),
  });
  const notifier = testNotifier();
  const runtime = ManagedRuntime.make(notifier.layer);
  runtimes.push(runtime);
  const base = effectBridge(runtime);
  const runs: Promise<unknown>[] = [];
  const bridge: typeof base = {
    ...base,
    runPromiseExit: (effect, options) => {
      const started = Promise.withResolvers<unknown>();
      runs.push(started.promise);
      const run = base.runPromiseExit(effect, options);
      started.resolve(run);
      return run;
    },
  };
  const noticeWaiters: (() => void)[] = [];
  const opened = Promise.withResolvers<unknown>();
  const open = Object.getOwnPropertyDescriptor(Modal.prototype, "open")!
    .value as (this: Modal) => void;
  vi.spyOn(Modal.prototype, "open").mockImplementation(function (this: Modal) {
    open.call(this);
    opened.resolve(runs.at(-1)!);
  });
  const context = Context.make(
    ZoteroPref,
    stubService<ZoteroPref["Service"]>("ZoteroPref", {
      current: Effect.succeed(
        stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
          dataDir,
          httpPort: 23119,
        }),
      ),
      get: () => Effect.succeed(false),
    }),
  ).pipe(
    Context.add(
      ZoteroReads,
      stubService<ZoteroReads["Service"]>("ZoteroReads", {}),
    ),
    Context.add(
      CitationLookup,
      stubService<CitationLookup["Service"]>("CitationLookup", {
        read: () => Effect.succeed(lookupAnswer()),
      }),
    ),
    Context.add(
      ProfileStyles,
      stubService<ProfileStyles["Service"]>("ProfileStyles", {
        ...fixedLoad({ state: "ready", value: null }),
        profileOf: (file) => Effect.succeed(reader.profileOf(file)),
        vaultStyleId: defaultProfileStyle,
      }),
    ),
    Context.add(FileSystem.FileSystem, fileSystem),
    Context.add(
      Vault,
      stubService<Vault["Service"]>("Vault", {
        cachedRead: () => Effect.succeed("[[Doe 2020]]\n"),
      }),
    ),
    Context.add(
      MetadataCache,
      stubService<MetadataCache["Service"]>("MetadataCache", {
        fileCache: () => Effect.succeed({ frontmatter }),
        firstLinkpathDest: () => Effect.succeed(null),
      }),
    ),
    Context.add(
      PandocEngine,
      engine ??
        stubService<PandocEngine["Service"]>("PandocEngine", {
          current: Effect.sync(() =>
            engineStarts ? { kind: "ready", version: "test" } : null,
          ),
          getEngine: Effect.suspend(
            (): Effect.Effect<unknown, PackEntryRefused> => {
              if (engineStarts) return Effect.promise(() => getEngine());
              return Effect.fail(
                PackEntryRefused.make({
                  pack: "pandoc",
                  label: "Pandoc engine",
                  status: { kind: "pack-damaged" },
                }),
              );
            },
          ).pipe(
            Effect.map(() =>
              stubService<CitationEngine>("CitationEngine", {
                prepareDocument: async () => prepared,
                renderPrepared: async (request) => {
                  rendered.push(request);
                  return new Uint8Array();
                },
                [Symbol.asyncDispose]: async () => {},
              }),
            ),
          ),
        }),
    ),
    Context.add(PandocFilter, {
      source:
        filter === null
          ? Effect.succeed(FILTER_SOURCE)
          : Effect.fail(
              PackEntryRefused.make({
                pack: "core",
                label: "Pandoc filter",
                status: filter,
              }),
            ),
    }),
    Context.add(
      CitationParse,
      stubService<CitationParse["Service"]>("CitationParse", {
        parse: ({ path, generation, text }) =>
          exportRun.unload
            ? Effect.interrupt
            : Effect.succeed({ path, generation, record: scanNote(text) }),
      }),
    ),
    Context.add(
      PluginHost,
      testPluginHost({ manifest: { id: "zotlit" } }).host,
    ),
    Context.add(
      ZoteroHttp,
      stubService<ZoteroHttp["Service"]>("ZoteroHttp", {}),
    ),
    Context.add(
      PluginSettings,
      stubService<PluginSettings["Service"]>("PluginSettings", {
        current: Effect.succeed(resolvedSettings),
      }),
    ),
    Context.add(
      Notifier,
      Notifier.of({
        ...notifier.service,
        progress: Effect.map(notifier.service.progress, (progress) => ({
          setMessage: (message) =>
            Effect.tap(progress.setMessage(message), () =>
              Effect.sync(() => {
                for (const resolve of noticeWaiters.splice(0)) resolve();
              }),
            ),
        })),
        track: (notice) => runtime.runSync(Notifier).track(notice),
      }),
    ),
  );
  const deps: PandocExportDeps = {
    app: stubService<App>("App", {}),
    vault: { basePath, vaultName: "Research" },
    bridge,
    context,
    openModal: openPandocExportModal,
  };
  registerPandocExport(
    stubService<Pick<Plugin, "addCommand">>("Plugin", {
      addCommand: (added: Command) => {
        command = added;
        return added;
      },
    }),
    {
      ...deps,
      workspace: { getActiveFile: Effect.succeed(note ? file : null) },
    },
  );

  if (!command) throw new Error("the export registered no command");
  const palette = command;
  return {
    file,
    close: () => runtime.dispose(),
    notices: notifier.notices,
    converted: () => getEngine.mock.calls.length > 0,
    rendered,
    offered: () => palette.checkCallback?.(true) === true,
    export: runExport,
    openDialog: () => dialog(runExport()),
    runFromPalette() {
      const started = runs.length;
      palette.checkCallback?.(false);
      return runs[started]!;
    },
    async openDialogFromPalette() {
      const started = runs.length;
      palette.checkCallback?.(false);
      const run = runs[started]!;
      return Object.assign(await dialog(null), { run });
    },
    async noticeWhere<T>(
      pick: (messages: NoticeMessage[]) => T | undefined,
    ): Promise<T> {
      for (;;) {
        const found = pick(
          notifier.notices.flatMap((notice) => notice.messages),
        );
        if (found !== undefined) return found;
        await new Promise<void>((resolve) => noticeWaiters.push(resolve));
      }
    },
  };

  async function runExport(): Promise<PandocExportOutcome> {
    const exit = await bridge.runPromiseExit(
      exportWithCitations(file, deps).pipe(Effect.provideContext(context)),
    );
    if (Exit.isSuccess(exit)) return exit.value;
    if (Cause.hasInterruptsOnly(exit.cause)) return { kind: "stopped" };
    throw Cause.squash(exit.cause);
  }

  async function dialog(outcome: Promise<PandocExportOutcome> | null) {
    await opened.promise;
    expect(Modal.instances).toHaveLength(1);
    const modal = Modal.instances.at(-1)!;
    const rows = settingsOf(modal.contentEl);
    const [format, style] = rows
      .flatMap((row) => row.components)
      .filter((component) => component instanceof DropdownComponent);
    expect(style!.options.length).toBeGreaterThan(1);
    return {
      format: format!,
      style: style!,
      dismiss: () => modal.close(),
      confirm: () =>
        rows
          .flatMap((row) => row.components)
          .find(
            (component): component is ButtonComponent =>
              component instanceof ButtonComponent &&
              component.text === m.pandoc_export_confirm(),
          )
          ?.click(),
      outcome,
    };
  }
}

function markdownFile(path: string): TFile {
  const file = new TFile();
  file.path = path;
  file.extension = "md";
  return file;
}

const runtimes: ManagedRuntime.ManagedRuntime<Notifier, never>[] = [];
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  vi.restoreAllMocks();
});

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "zotlit-export-styles-"));
  await mkdir(join(dataDir, "styles"));
  await Promise.all(
    [NOTE_STYLE, VAULT_STYLE].map((style, index) =>
      writeFile(join(dataDir, "styles", `${index}.csl`), styleXml(style)),
    ),
  );
});
afterAll(() => rm(dataDir, { recursive: true, force: true }));

beforeEach(() => {
  Modal.instances.length = 0;
  exportRun.unload = false;
});

describe("the Export note with citations command", () => {
  effectIt.effect("closes a pending export dialog on unload", () =>
    Effect.gen(function* () {
      const vault = openVault({ note: {} });
      const dialog = yield* Effect.promise(() => vault.openDialog());
      expect(Modal.instances.at(-1)?.isOpen).toBe(true);
      yield* Effect.promise(() => vault.close());
      expect(Modal.instances.at(-1)?.isOpen).toBe(false);
      const outcome = yield* Effect.promise(() => dialog.outcome!);
      expect(outcome).toEqual({
        kind: "stopped",
      });
      expect(vault.converted()).toBe(false);
    }),
  );

  effectIt.effect(
    "finishes a started destination write before unload ends",
    () =>
      Effect.gen(function* () {
        const basePath = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "zotlit-export-"))),
          (dir) =>
            Effect.promise(() => rm(dir, { recursive: true, force: true })),
        );
        const started = Promise.withResolvers<void>();
        const writing = Promise.withResolvers<void>();
        const fileSystem: FileSystem.FileSystem = {
          ...nodeFileSystem,
          writeFile: (...args) =>
            Effect.gen(function* () {
              started.resolve();
              yield* Effect.promise(() => writing.promise);
              yield* nodeFileSystem.writeFile(...args);
            }),
        };
        const vault = openVault({ note: {}, basePath, fileSystem });
        const dialog = yield* Effect.promise(() => vault.openDialog());
        dialog.confirm();
        yield* Effect.promise(() => started.promise);
        let closed = false;
        const closing = vault.close().then(() => {
          closed = true;
        });
        yield* Effect.yieldNow;
        expect(closed).toBe(false);
        writing.resolve();
        yield* Effect.promise(() => closing);
        const file = yield* Effect.promise(() =>
          readFile(join(basePath, "draft.docx")),
        );
        expect(file).toHaveLength(0);
      }),
  );

  it("reports a typed filesystem refusal as an unwritable destination", async () => {
    await using stack = new AsyncDisposableStack();
    const root = stack.adopt(
      await mkdtemp(join(tmpdir(), "zotlit-export-")),
      (dir) => rm(dir, { recursive: true, force: true }),
    );
    const vault = openVault({ note: {}, basePath: join(root, "missing") });
    const dialog = await vault.openDialog();
    dialog.confirm();
    expect(await dialog.outcome).toEqual({
      kind: "failed",
      problem: {
        kind: "destination-unwritable",
        detail: anyOf(String),
      },
    });
    expect(await readdir(root)).toEqual([]);
  });

  it("is offered for the active Markdown note", () => {
    expect(openVault({ note: {} }).offered()).toBe(true);
  });

  it("stays out of reach for a file that is no note", () => {
    const vault = openVault({ note: {} });
    vault.file.extension = "canvas";

    expect(vault.offered()).toBe(false);
  });

  it("opens the dialog on the style the note itself names", async () => {
    const vault = openVault({
      note: { "zotlit-csl": NOTE_STYLE.id },
      settings: { "citation.references-style": VAULT_STYLE.id },
    });

    const dialog = await vault.openDialog();

    expect(dialog.style.getValue()).toBe(NOTE_STYLE.id);
  });

  it("opens the dialog on the vault style where the note names none", async () => {
    const vault = openVault({
      note: {},
      settings: { "citation.references-style": VAULT_STYLE.id },
    });

    const dialog = await vault.openDialog();

    expect(dialog.style.getValue()).toBe(VAULT_STYLE.id);
  });

  it("converts nothing where the user dismissed the dialog", async () => {
    const vault = openVault({ note: {} });

    const dialog = await vault.openDialog();
    dialog.dismiss();
    await dialog.outcome;

    expect(vault.converted()).toBe(false);
  });

  it("opens no dialog for a note whose own style property holds no ID", async () => {
    const vault = openVault({ note: { "zotlit-csl": ["a-list"] } });

    expect(await vault.export()).toEqual({
      kind: "failed",
      problem: { kind: "document-style-invalid" },
    });

    expect(vault.converted()).toBe(false);
    expect(Modal.instances).toHaveLength(0);
  });

  it("names the style the finished export cites with", async () => {
    await using stack = new AsyncDisposableStack();
    const basePath = stack.adopt(
      await mkdtemp(join(tmpdir(), "zotlit-export-")),
      (dir) => rm(dir, { recursive: true, force: true }),
    );
    const vault = openVault({
      note: {},
      settings: { "citation.references-style": VAULT_STYLE.id },
      basePath,
    });

    const dialog = await vault.openDialog();
    dialog.confirm();

    expect(await dialog.outcome).toEqual({
      kind: "exported",
      destination: join(basePath, "draft.docx"),
      styleTitle: VAULT_STYLE.title,
    });
    expect(
      vault.rendered.map(({ format, styleXml }) => [format, styleXml]),
    ).toEqual([["docx", styleXml(VAULT_STYLE)]]);
    expect(await readFile(join(basePath, "draft.docx"))).toHaveLength(0);
  });

  it("writes the export the palette entry runs", async () => {
    await using stack = new AsyncDisposableStack();
    const basePath = stack.adopt(
      await mkdtemp(join(tmpdir(), "zotlit-export-")),
      (dir) => rm(dir, { recursive: true, force: true }),
    );
    const vault = openVault({ note: {}, basePath });

    const dialog = await vault.openDialogFromPalette();
    dialog.confirm();
    await dialog.run;

    expect(await readdir(basePath)).toEqual(["draft.docx"]);
    expect(vault.notices).toHaveLength(1);
  });

  effectIt.effect(
    "names ZotLit Pandoc Pack and opens its page where it is absent, and exports once Obsidian installs it",
    () =>
      Effect.gen(function* () {
        const open = vi.spyOn(window, "open").mockReturnValue(null);
        const basePath = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "zotlit-export-"))),
          (dir) =>
            Effect.promise(() => rm(dir, { recursive: true, force: true })),
        );
        const entries = {
          [PANDOC_ENGINE.id]: new Uint8Array([0, 97, 115, 109]),
        };
        const pins = yield* Effect.promise(() => acceptedPins(entries));
        const pandoc = packDevice(null, "1.0.0", pins);
        const prepared: PreparedDocument = {
          citedIds: [],
          withCitedIds: () => prepared,
        };
        const engine = yield* packBinary(
          {
            ...PANDOC_ENGINE,
            createEngine: () =>
              Promise.resolve(
                stubService<CitationEngine>("CitationEngine", {
                  prepareDocument: async () => prepared,
                  renderPrepared: async () => new Uint8Array(),
                  [Symbol.asyncDispose]: async () => {},
                }),
              ),
          },
          { pandoc },
        );
        const vault = openVault({ note: {}, engine, basePath });

        const missing = yield* Effect.promise(() => vault.export());
        expect(missing).toEqual({
          kind: "pack-missing",
          pack: "pandoc",
          status: { kind: "pack-absent" },
        });
        yield* Effect.promise(() => vault.runFromPalette());
        const shown = yield* Effect.promise(() =>
          vault.noticeWhere((messages) =>
            messages.find((message) => typeof message !== "string"),
          ),
        );
        const notice = noticeContentOf(shown);
        expect(Modal.instances).toHaveLength(0);
        expect(notice.lines).toEqual([
          packStatusSentence("pandoc", { kind: "pack-absent" }),
        ]);
        notice.actions?.[0]?.run();
        expect(open.mock.calls).toEqual([
          ["obsidian://show-plugin?id=zotlit-pandoc"],
        ]);

        const installed = yield* Effect.promise(() => packFile(entries));
        pandoc.install(installed);
        pandoc.announce();
        const dialog = yield* Effect.promise(() => vault.openDialog());
        dialog.confirm();

        const exported = yield* Effect.promise(() => dialog.outcome!);
        expect(exported).toMatchObject({
          kind: "exported",
          destination: join(basePath, "draft.docx"),
        });
      }).pipe(Effect.scoped),
  );

  it("answers a pack that gives no engine at the first borrow as a missing engine", async () => {
    const vault = openVault({ note: {}, engineStarts: false });

    const dialog = await vault.openDialog();
    dialog.confirm();

    expect(await dialog.outcome).toEqual({
      kind: "pack-missing",
      pack: "pandoc",
      status: { kind: "pack-damaged" },
    });
  });

  it("answers a pack that gives no Lua filter of ZotLit as a missing pack", async () => {
    const vault = openVault({ note: {}, filter: { kind: "pack-outdated" } });

    const dialog = await vault.openDialog();
    dialog.confirm();

    expect(await dialog.outcome).toEqual({
      kind: "pack-missing",
      pack: "core",
      status: { kind: "pack-outdated" },
    });
  });

  it("names the pack that holds the Lua filter where that pack gives none", async () => {
    const vault = openVault({ note: {}, filter: { kind: "pack-outdated" } });

    const dialog = await vault.openDialogFromPalette();
    dialog.confirm();
    await dialog.run;
    const shown = vault.notices.at(-1)!.messages.at(-1);

    const { title, lines } = noticeContentOf(shown);
    expect(lines).toEqual([
      packStatusSentence("core", { kind: "pack-outdated" }),
    ]);
    expect(title).toContain(PACKS.core.name);
    expect(title).not.toContain(PACKS.pandoc.name);
  });

  it("stops without a file where the export run is interrupted", async () => {
    exportRun.unload = true;
    await using stack = new AsyncDisposableStack();
    const basePath = stack.adopt(
      await mkdtemp(join(tmpdir(), "zotlit-export-")),
      (dir) => rm(dir, { recursive: true, force: true }),
    );
    const vault = openVault({ note: {}, basePath });

    const dialog = await vault.openDialog();
    dialog.confirm();

    expect(await dialog.outcome).toEqual({ kind: "stopped" });
    expect(vault.converted()).toBe(true);
    expect(await readdir(basePath)).toEqual([]);
  });

  it("stops rather than exporting in another style where Zotero lacks the vault style", async () => {
    const vault = openVault({
      note: {},
      settings: { "citation.references-style": MISSING_STYLE_ID },
    });

    const dialog = await vault.openDialog();
    dialog.confirm();

    expect(await dialog.outcome).toEqual({
      kind: "failed",
      problem: { kind: "style-invalid", style: MISSING_STYLE_ID },
    });
    expect(vault.converted()).toBe(false);
  });

  it("names the Profile when its selected style is unavailable", async () => {
    const vault = openVault({
      note: {
        "zotero-note-key": "1/NOTE1234",
        "zotlit-profile": PROFILE_ID,
      },
      settings: {
        profiles: [
          {
            id: PROFILE_ID,
            label: "Research",
            bindings: { "citation.references-style": MISSING_STYLE_ID },
          },
        ],
      },
    });

    const dialog = await vault.openDialog();
    expect(dialog.style.getValue()).toBe(MISSING_STYLE_ID);
    dialog.confirm();

    expect(await dialog.outcome).toEqual({
      kind: "failed",
      problem: { kind: "profile-style-invalid", styleId: MISSING_STYLE_ID },
    });
    expect(vault.converted()).toBe(false);
  });
});
