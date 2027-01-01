import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { App, PluginManifest } from "obsidian";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { docsUrl } from "@zotlit/obsidian-kit/docs-url.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { ReaderStatus } from "./status.ts";
import { readerStatusCopy, runReaderAction } from "./status.ts";

const BRAT = "obsidian42-brat";
const IN_BRAT = "obsidian://brat?plugin=aidenlx/zotlit-reader";
const INSTALL_STEPS = docsUrl(
  "/docs/how-to/read-pdfs-in-zotlit-reader#install",
);

const open = vi.fn<(url: string) => void>();

beforeEach(() => {
  vi.stubGlobal("window", { open });
});

afterEach(() => {
  open.mockReset();
  vi.unstubAllGlobals();
});

function vaultWithBrat() {
  const running: Record<string, unknown> = {};
  const handlers = new Map<string, () => void>();
  const app = stubService<App>("App", {
    plugins: stubService<App["plugins"]>("App.plugins", {
      plugins: running,
      manifests: {
        [BRAT]: stubService<PluginManifest>("PluginManifest", {}),
      },
    }),
    workspace: stubService<App["workspace"]>("App.workspace", {
      protocolHandler: { handlers },
    }),
  });
  return {
    app,
    startBrat: () => (running[BRAT] = {}),
    finishBratStart: () => handlers.set("brat", () => {}),
  };
}

const actionOf = (status: ReaderStatus) => readerStatusCopy(status).action!;

it.effect.each(["install", "update-reader"] as const)(
  "opens ZotLit Reader in BRAT for %s",
  (status) =>
    Effect.gen(function* () {
      const { app, startBrat, finishBratStart } = vaultWithBrat();
      startBrat();
      finishBratStart();
      yield* runReaderAction(app, actionOf(status));
      expect(open.mock.calls).toEqual([[IN_BRAT]]);
    }),
);

it.effect.each(["install", "update-reader"] as const)(
  "opens the install steps for %s until BRAT can receive its link, and BRAT from the same button then",
  (status) =>
    Effect.gen(function* () {
      const { app, startBrat, finishBratStart } = vaultWithBrat();
      const action = actionOf(status);
      yield* runReaderAction(app, action);
      startBrat();
      yield* runReaderAction(app, action);
      finishBratStart();
      yield* runReaderAction(app, action);
      expect(open.mock.calls).toEqual([
        [INSTALL_STEPS],
        [INSTALL_STEPS],
        [IN_BRAT],
      ]);
    }),
);

it.effect("opens ZotLit in the community plugins to update ZotLit", () =>
  Effect.gen(function* () {
    const { app } = vaultWithBrat();
    yield* runReaderAction(app, actionOf("update-zotlit"));
    expect(open.mock.calls).toEqual([["obsidian://show-plugin?id=zotlit"]]);
  }),
);
