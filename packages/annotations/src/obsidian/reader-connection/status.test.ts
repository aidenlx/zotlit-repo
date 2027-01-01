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

function vaultWithBrat({ on }: { readonly on: boolean }) {
  const running: Record<string, unknown> = on ? { [BRAT]: {} } : {};
  const app = stubService<App>("App", {
    plugins: stubService<App["plugins"]>("App.plugins", {
      plugins: running,
      manifests: {
        [BRAT]: stubService<PluginManifest>("PluginManifest", {}),
      },
    }),
  });
  return { app, turnBratOn: () => (running[BRAT] = {}) };
}

const actionOf = (status: ReaderStatus) => readerStatusCopy(status).action!;

it.effect.each(["install", "update-reader"] as const)(
  "opens ZotLit Reader in BRAT for %s",
  (status) =>
    Effect.gen(function* () {
      const { app } = vaultWithBrat({ on: true });
      yield* runReaderAction(app, actionOf(status));
      expect(open.mock.calls).toEqual([[IN_BRAT]]);
    }),
);

it.effect(
  "opens the install steps while BRAT is off, and BRAT from the same button once it is on",
  () =>
    Effect.gen(function* () {
      const { app, turnBratOn } = vaultWithBrat({ on: false });
      const install = actionOf("install");
      yield* runReaderAction(app, install);
      turnBratOn();
      yield* runReaderAction(app, install);
      expect(open.mock.calls).toEqual([[INSTALL_STEPS], [IN_BRAT]]);
    }),
);

it.effect("opens ZotLit in the community plugins to update ZotLit", () =>
  Effect.gen(function* () {
    const { app } = vaultWithBrat({ on: true });
    yield* runReaderAction(app, actionOf("update-zotlit"));
    expect(open.mock.calls).toEqual([["obsidian://show-plugin?id=zotlit"]]);
  }),
);
