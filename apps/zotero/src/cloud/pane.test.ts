import { Effect, Layer, ManagedRuntime, Redacted } from "effect";
import { afterEach, expect, it, vi } from "vitest";

import { storageOrigins } from "@zotlit/cloud-contract/lines";

import type { FileSyncRecord, ZoteroFileSync } from "./zotero-storage.ts";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {};
});

import { CompanionCloud } from "./cloud-api.ts";
import { storageAddress } from "./file-sync.ts";
import { attachPane } from "./pane.ts";
import { ZoteroStorage } from "./zotero-storage.ts";

import { layerClipboard } from "#kit/clipboard.ts";
import { CredentialStore } from "#kit/credential-store.ts";
import { Dialogs } from "#kit/dialogs.ts";
import { ZoteroEnv } from "#kit/env.ts";
import { Launcher, LaunchError } from "#kit/launcher.ts";
import { ZoteroNotifier } from "#kit/notifier.ts";
import { ZoteroSync } from "#kit/zotero-sync.ts";

const PASSWORD = "pw-4f9c1e7a-secret";
const USERNAME = "wd_ours";

const RECORD: FileSyncRecord = {
  line: "beta",
  username: USERNAME,
  prior: {
    enabled: true,
    protocol: "zotero",
    scheme: "https",
    url: "",
    username: "",
  },
};

const SETTINGS: ZoteroFileSync = {
  enabled: true,
  protocol: "webdav",
  ...storageAddress(storageOrigins.beta),
  username: USERNAME,
};

class PaneElement extends EventTarget {
  hidden = false;
  type = "";
  value = "";
  readonly style = {};
  setAttribute() {}
  removeAttribute() {}
}

class PaneWindow extends EventTarget {
  readonly document: Document;

  constructor(getElementById: (id: string) => unknown) {
    super();
    this.document = { getElementById } as Document;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function openPane() {
  vi.stubGlobal("Zotero", {
    Utilities: {
      Internal: {
        copyTextToClipboard() {
          throw new Error("the clipboard is not available");
        },
      },
    },
  });
  const elements = new Map<string, PaneElement>();
  const element = (id: string) => {
    const known = elements.get(id) ?? new PaneElement();
    elements.set(id, known);
    return known;
  };
  const services = Layer.mergeAll(
    Layer.mock(CompanionCloud, {
      line: "beta",
      storageUsage: () => Effect.never,
    }),
    Layer.mock(CredentialStore, {}),
    Layer.mock(Dialogs, {}),
    Layer.mock(Launcher, {
      open: () => Effect.fail(LaunchError.make({ cause: "no browser" })),
    }),
    Layer.mock(ZoteroEnv, { profileDir: "", dataDir: "", locale: "en-US" }),
    Layer.mock(ZoteroNotifier, { observe: () => Effect.succeed("observer") }),
    Layer.mock(ZoteroSync, {
      password: Effect.succeed(Redacted.make(PASSWORD)),
    }),
    Layer.mock(ZoteroStorage, {
      settings: Effect.succeed(SETTINGS),
      record: Effect.succeed(RECORD),
      accountCheckPending: Effect.succeed(false),
    }),
    layerClipboard,
  );
  const runtime = ManagedRuntime.make(
    Layer.effectDiscard(
      attachPane({
        root: new EventTarget() as Element,
        window: new PaneWindow(element) as Window,
      }),
    ).pipe(Layer.provide(services)),
  );
  await runtime.runPromise(Effect.void);
  await vi.waitFor(() =>
    expect(element("zotlit-cloud-username").value).toBe(USERNAME),
  );
  return {
    click: (id: string) => element(id).dispatchEvent(new Event("command")),
    password: element("zotlit-cloud-password"),
    [Symbol.asyncDispose]: () => runtime.dispose(),
  };
}

it.each([
  ["its copy", "zotlit-cloud-copy-password"],
  ["a browser launch", "zotlit-cloud-files"],
])("hides a shown password again when %s fails", async (_action, button) => {
  await using pane = await openPane();
  pane.click("zotlit-cloud-show-password");
  await vi.waitFor(() => expect(pane.password.value).toBe(PASSWORD));

  pane.click(button);

  await vi.waitFor(() => expect(pane.password.value).toBe(""));
  expect(pane.password.type).toBe("password");
});
