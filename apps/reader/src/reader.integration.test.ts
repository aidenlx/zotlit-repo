// @vitest-environment happy-dom
import { Layer } from "effect";
import { readFile } from "node:fs/promises";
import type { App, DataAdapter, PluginManifest, WorkspaceLeaf } from "obsidian";
import { Events, Plugin } from "obsidian";
import { expect, it } from "vitest";

import "@zotlit/pdfjs/worker";
import { nodeAdapter } from "@zotlit/obsidian-kit/__fixtures__/node-adapter.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { setMockPlatform } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { PDFJS_PACK_ENTRIES } from "@zotlit/pdf-reader/pack-entries";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import type { CapturedLogRecord } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { layerTestSettings } from "@zotlit/plugin-services/__fixtures__/settings.ts";
import { PACKS } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { jsonLine } from "@zotlit/plugin-services/obsidian/log/vault-sink.ts";
import { packFile } from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__/managed-binary.ts";
import { layerResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { shellProvided } from "@zotlit/plugin-shell/obsidian/feature.ts";
import type { ShellPluginInstance } from "@zotlit/plugin-shell/obsidian/feature.ts";
import type {
  ConnectHandlers,
  ConnectRequest,
  ReaderApi,
  RefuseReason,
} from "@zotlit/reader-api";
import { CONNECT_EVENT, connectReader, READY_EVENT } from "@zotlit/reader-api";
import { reader } from "@zotlit/reader-feature/obsidian/feature.ts";
import { decodeFileGroup } from "@zotlit/resource-pack/file-group.ts";

import { host } from "./host.ts";

setMockPlatform({ isMacOS: false, isWin: false });

const manifest: PluginManifest = {
  id: "zotlit-reader",
  name: "ZotLit Reader",
  version: "0.1.0",
  minAppVersion: "1.15.1",
  author: "AidenLx",
  description: "",
};

class ReaderPlugin extends Plugin {
  declare readonly api: ReaderApi | undefined;
  registerView(): void {}
}

function registries() {
  const views: Record<string, string> = { pdf: "pdf" };
  const embeds: Record<string, unknown> = { pdf: "obsidian-embed" };
  return {
    viewRegistry: {
      typeByExtension: views,
      getViewCreatorByType: () => undefined,
      registerExtensions: (extensions: readonly string[], viewType: string) => {
        for (const extension of extensions) views[extension] = viewType;
      },
      unregisterExtensions: (extensions: readonly string[]) => {
        for (const extension of extensions) delete views[extension];
      },
    },
    embedRegistry: {
      embedByExtension: embeds,
      registerExtension: (extension: string, creator: unknown) => {
        embeds[extension] = creator;
      },
      unregisterExtension: (extension: string) => {
        delete embeds[extension];
      },
    },
  };
}

type Registries = ReturnType<typeof registries>;
type MaybeRegistries = {
  readonly [K in keyof Registries]?: Registries[K] | undefined;
};

function readerWorkspace(): App["workspace"] {
  return Object.assign(new Events() as App["workspace"], {
    getLeavesOfType: (_viewType: string): WorkspaceLeaf[] => [],
  });
}

async function startReader(options: {
  readonly registries: boolean;
  readonly pack?: boolean;
  readonly saved?: Record<string, unknown>;
  readonly workspace?: App["workspace"];
}) {
  const workspace = options.workspace ?? readerWorkspace();
  const app = stubService<App & MaybeRegistries>("App", {
    workspace,
    plugins: Object.assign(new Events(), {
      plugins: {},
      manifests: Object.fromEntries(
        options.pack ? [[PACKS.reader.id, packManifest]] : [],
      ) as Record<string, PluginManifest>,
      loadManifest: () => Promise.resolve(),
      installPlugin: () => Promise.resolve(false),
      disablePlugin: () => Promise.resolve(),
      enablePlugin: () => Promise.resolve(true),
      enablePluginAndSave: () => Promise.resolve(true),
    }),
    ...(options.pack
      ? {
          vault: stubService<App["vault"]>("Vault", {
            adapter: stubService<DataAdapter>("DataAdapter", {
              ...nodeAdapter(() => readerPack),
            }),
          }),
        }
      : {}),
    ...(options.registries
      ? registries()
      : { viewRegistry: undefined, embedRegistry: undefined }),
  });
  const plugin = new ReaderPlugin(app, manifest) as ReaderPlugin &
    ShellPluginInstance;
  const writes: Record<string, unknown>[] = [];
  const notifier = testNotifier();
  const stack = new AsyncDisposableStack();
  const logs = stack.use(captureLogRecords());
  const runtime = buildRuntime(
    Layer.mergeAll(
      notifier.layer,
      Layer.provide(
        layerResourcePackPlatform("reader"),
        Layer.succeed(ObsidianApp, app),
      ),
      layerTestSettings(
        {
          loadData: async () => options.saved ?? null,
          saveData: async (data: Record<string, unknown>) => {
            writes.push(data);
          },
        },
        host.settings,
      ),
    ),
    stack,
  );
  await runtime.context();
  const bridge = effectBridge(runtime);
  plugin.load();
  reader.onload({
    plugin,
    app,
    manifest,
    stack,
    runtime,
    bridge,
    read: (effect) => runtime.runSync(shellProvided(effect)),
    handlesOf: () => {
      throw new Error("The reader reads no other feature's handles");
    },
  });
  return {
    app,
    plugin,
    logs: logs.records,
    notices: notifier.notices,
    writes,
    release: () => bridge.runPromise(runtime.runSync(PluginSettings).release),
    setOpenAllPdfs: (on: boolean) =>
      bridge.runPromise(
        runtime.runSync(PluginSettings).update({ "reader.open-all-pdfs": on }),
      ),
    [Symbol.asyncDispose]: async () => {
      plugin.unload();
      await stack.disposeAsync();
    },
  };
}

it("opens every PDF, embed and hover preview in the reader after a new install", async () => {
  await using started = await startReader({ registries: true });
  expect(started.app.viewRegistry?.typeByExtension.pdf).toBe("zotlit-pdf");
  expect(started.app.embedRegistry?.embedByExtension.pdf).not.toBe(
    "obsidian-embed",
  );
  expect(started.notices).toEqual([]);
});

it('gives PDFs back to Obsidian when "Open all PDFs" is turned off, and takes them again when it is turned on', async () => {
  await using started = await startReader({ registries: true });
  const { viewRegistry, embedRegistry } = started.app;

  await started.setOpenAllPdfs(false);
  await expect.poll(() => viewRegistry?.typeByExtension.pdf).toBe("pdf");
  expect(embedRegistry?.embedByExtension.pdf).toBe("obsidian-embed");

  await started.setOpenAllPdfs(true);
  await expect.poll(() => viewRegistry?.typeByExtension.pdf).toBe("zotlit-pdf");
  expect(embedRegistry?.embedByExtension.pdf).not.toBe("obsidian-embed");
});

it("shows a notice when this version of Obsidian gives the reader no way to open all PDFs", async () => {
  await using started = await startReader({ registries: false });
  await expect.poll(() => started.notices).toHaveLength(1);
});

it("saves only the Reader's own keys in its data.json, and keeps PDFs in Obsidian's viewer after a restart with the row off", async () => {
  let saved: Record<string, unknown> | undefined;
  {
    await using started = await startReader({ registries: true });
    await started.setOpenAllPdfs(false);
    await started.release();
    saved = started.writes.at(-1);
  }
  expect(Object.keys(saved ?? {}).sort()).toEqual([
    "__VERSION__",
    "reader.open-all-pdfs",
  ]);
  await using restarted = await startReader({ registries: true, saved });
  expect(restarted.app.viewRegistry?.typeByExtension.pdf).toBe("pdf");
});

function client() {
  const answers: (
    | { readonly accepted: ReaderApi }
    | { readonly refused: RefuseReason }
    | "absent"
  )[] = [];
  const handlers: ConnectHandlers = {
    onAccept: (accepted) => answers.push({ accepted }),
    onRefuse: (refused) => answers.push({ refused }),
    onAbsent: () => answers.push("absent"),
  };
  return {
    answers,
    handlers,
    connect: (workspace: App["workspace"]) =>
      connectReader(workspace, "reader-probe", handlers),
  };
}

interface ArchiveLine {
  readonly level: string;
  readonly message: string;
  readonly logger: string;
  readonly properties: Readonly<Record<string, unknown>>;
}

function logged(records: readonly CapturedLogRecord[], logger: string) {
  return records
    .map((record) => JSON.parse(jsonLine(record)) as ArchiveLine)
    .filter((line) =>
      line.logger.startsWith(`zotlit-reader.obsidian.${logger}`),
    )
    .map(({ level, message, properties }) => ({ level, message, properties }));
}

it("gives a plugin built with the Reader's API version the API, the same object as plugin.api", async () => {
  await using started = await startReader({ registries: true });
  const probe = client();
  probe.connect(started.app.workspace);
  expect(probe.answers).toHaveLength(1);
  const [answer] = probe.answers;
  expect(answer).toHaveProperty("accepted");
  const api = (answer as { readonly accepted: ReaderApi }).accepted;
  expect(api).toBe(started.plugin.api);
  expect(api.viewType).toBe("zotlit-pdf");
  expect(logged(started.logs, "interop")).toEqual([]);
});

it("refuses a plugin built with version 2, names the Reader as the plugin to update, and writes one log line", async () => {
  await using started = await startReader({ registries: true });
  const { answers, handlers } = client();
  const events: Events = started.app.workspace;
  events.trigger(CONNECT_EVENT, {
    client: "reader-probe",
    major: 2,
    minor: 0,
    accept: (api) => handlers.onAccept(api),
    refuse: (reason) => handlers.onRefuse(reason),
  } satisfies ConnectRequest);
  expect(answers).toEqual([{ refused: { outdated: "reader" } }]);
  await expect.poll(() => logged(started.logs, "interop")).toHaveLength(1);
  expect(logged(started.logs, "interop")[0]!.properties).toMatchObject({
    client: "reader-probe",
    major: 2,
    minor: 0,
  });
  expect(started.notices).toEqual([]);
});

it("connects a plugin that loaded first when the Reader starts, and says it is ready once", async () => {
  const workspace = readerWorkspace();
  let ready = 0;
  const events: Events = workspace;
  events.on(READY_EVENT, () => {
    ready++;
  });
  const probe = client();
  probe.connect(workspace);
  expect(probe.answers).toEqual(["absent"]);
  await using started = await startReader({ registries: true, workspace });
  expect(ready).toBe(1);
  expect(probe.answers).toHaveLength(2);
  expect(probe.answers[1]).toEqual({ accepted: started.plugin.api });
});

it("at unload, tells connected plugins first while the Reader still opens PDFs, then gives PDFs back and answers no later plugin", async () => {
  const workspace = readerWorkspace();
  const seen: (string | undefined)[] = [];
  let typeByExtension: Record<string, string> | undefined;
  {
    await using started = await startReader({ registries: true, workspace });
    typeByExtension = started.app.viewRegistry?.typeByExtension;
    started.plugin.api!.onClose(() => {
      seen.push(typeByExtension?.pdf);
    });
  }
  expect(seen).toEqual(["zotlit-pdf"]);
  expect(typeByExtension?.pdf).toBe("pdf");
  const later = client();
  later.connect(workspace);
  expect(later.answers).toEqual(["absent"]);
});

interface PdfjsWorkerModule {
  readonly WorkerMessageHandler: {
    initializeFromPort(port: MessagePort): void;
  };
}

const packManifest: PluginManifest = {
  id: PACKS.reader.id,
  name: PACKS.reader.name,
  version: "1.0.0",
  minAppVersion: "1.15.1",
  author: "AidenLx",
  description: "",
  dir: `.obsidian/plugins/${PACKS.reader.id}`,
};

async function pdfjsFile(file: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(
    await readFile(
      new URL(import.meta.resolve(`@zotlit/pdf-reader/pack/${file}`)),
    ),
  );
}

const readerPack = await packFile({
  [PDFJS_PACK_ENTRIES.worker]: await pdfjsFile("pdfjs-worker.js"),
  [PDFJS_PACK_ENTRIES.data]: await pdfjsFile("pdfjs-data.bin"),
});

/** Answers as the pack Worker of the Reader does, from the files of its two entries. */
class InProcessPackWorker extends EventTarget {
  postMessage(): void {
    void Promise.all([
      pdfjsFile("pdfjs-worker.js"),
      pdfjsFile("pdfjs-data.bin"),
    ]).then(([worker, data]) =>
      this.dispatchEvent(
        new MessageEvent("message", {
          data: { ok: true, worker, files: decodeFileGroup(data) },
        }),
      ),
    );
  }

  terminate(): void {}
}

class InProcessWorker extends EventTarget {
  readonly #port: MessagePort;

  constructor() {
    super();
    const { port1, port2 } = new MessageChannel();
    const pdfjsWorker = Reflect.get(
      globalThis,
      "pdfjsWorker",
    ) as PdfjsWorkerModule;
    pdfjsWorker.WorkerMessageHandler.initializeFromPort(port2);
    port1.onmessage = (event: MessageEvent<unknown>) =>
      this.dispatchEvent(new MessageEvent("message", { data: event.data }));
    this.#port = port1;
  }

  postMessage(data: unknown, transfer: Transferable[] = []): void {
    this.#port.postMessage(data, transfer);
  }

  terminate(): void {
    this.#port.close();
  }
}

function runPdfjsInProcess(): Disposable {
  const previous = globalThis.Worker;
  Object.assign(globalThis, {
    Worker: function InProcessWorkers(_url: string, options?: WorkerOptions) {
      return options?.name === "zpr-resource-pack"
        ? new InProcessPackWorker()
        : new InProcessWorker();
    },
  });
  return {
    [Symbol.dispose]: () => {
      Object.assign(globalThis, { Worker: previous });
    },
  };
}

it("writes the reason, the error and its cause when a PDF is damaged or missing", async () => {
  using _pdfjs = runPdfjsInProcess();
  await using started = await startReader({ registries: true, pack: true });
  const api = started.plugin.api!;
  await expect(
    api.loadDocument({
      key: "Papers/damaged.pdf",
      name: "damaged.pdf",
      read: async () => new TextEncoder().encode("not a PDF"),
    }),
  ).rejects.toMatchObject({ reason: "invalid" });
  await expect(
    api.loadDocument({
      key: "Papers/missing.pdf",
      name: "missing.pdf",
      read: async () => {
        throw new Error("ENOENT: no such file or directory");
      },
    }),
  ).rejects.toMatchObject({ reason: "unreadable" });
  expect(
    logged(started.logs, "pdf-reader.engine").filter(
      ({ level }) => level === "WARN",
    ),
  ).toMatchObject([
    {
      message: "Could not load a PDF",
      properties: {
        source: "Papers/damaged.pdf",
        error: {
          _tag: "PdfLoadError",
          reason: "invalid",
          cause: {
            name: "InvalidPDFException",
            message: "Invalid PDF structure.",
          },
        },
      },
    },
    {
      message: "Could not load a PDF",
      properties: {
        source: "Papers/missing.pdf",
        error: {
          _tag: "PdfLoadError",
          reason: "unreadable",
          cause: {
            name: "Error",
            message: "ENOENT: no such file or directory",
          },
        },
      },
    },
  ]);
});
