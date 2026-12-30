import { Effect, Layer, SubscriptionRef } from "effect";
import { expect, it, vi } from "vitest";

import { storageOrigins } from "@zotlit/cloud-contract/lines";

import type { FileSyncRecord, ZoteroFileSync } from "./zotero-storage.ts";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {
    formatValue(id: string, args?: Record<string, string>) {
      return Promise.resolve([id, ...Object.values(args ?? {})].join(" "));
    }
  };
});

import type { Question } from "#kit/dialogs.ts";

import { CompanionCloud } from "./cloud-api.ts";
import { makeCloudFileSync } from "./cloud-file-sync.ts";
import { storageAddress } from "./file-sync.ts";
import { ZoteroStorage } from "./zotero-storage.ts";

import { CredentialStore } from "#kit/credential-store.ts";
import { Dialogs } from "#kit/dialogs.ts";
import { ZoteroEnv } from "#kit/env.ts";
import { Launcher } from "#kit/launcher.ts";
import { ZoteroSync } from "#kit/zotero-sync.ts";

const RECORD: FileSyncRecord = {
  line: "beta",
  credentialName: "Zotero on old-mac",
  username: "wd_ours",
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
  username: RECORD.username,
};

async function press(
  button: "stop" | "turnOn",
  { answer = true, enabled = true } = {},
) {
  const questions: Question[] = [];
  let settings: ZoteroFileSync = { ...SETTINGS, enabled };
  let record: FileSyncRecord | undefined = RECORD;
  const services = Layer.mergeAll(
    Layer.mock(CompanionCloud, { line: "beta" }),
    Layer.mock(CredentialStore, { remove: () => Effect.void }),
    Layer.mock(Dialogs, {
      confirm: (_window, question) =>
        Effect.sync(() => {
          questions.push(question);
          return answer;
        }),
    }),
    Layer.mock(Launcher, {}),
    Layer.mock(ZoteroEnv, {
      profileDir: "",
      dataDir: "",
      locale: "en-US",
      hostName: Effect.succeed("lab-mac"),
    }),
    Layer.mock(ZoteroSync, {
      resetFileStates: Effect.void,
      dropController: Effect.void,
      redrawPane: () => Effect.void,
    }),
    Layer.mock(ZoteroStorage, {
      settings: Effect.sync(() => settings),
      write: (next) =>
        Effect.sync(() => {
          settings = next;
        }),
      record: Effect.sync(() => record),
      saveRecord: (next) =>
        Effect.sync(() => {
          record = next;
        }),
      nameToCheck: Effect.undefined,
    }),
  );
  const flow = await Effect.runPromise(
    Effect.gen(function* () {
      const fileSync = yield* makeCloudFileSync({} as Window);
      yield* fileSync[button];
      return yield* SubscriptionRef.get(fileSync.flow);
    }).pipe(Effect.scoped, Effect.provide(services)),
  );
  return { flow, record, questions, settings };
}

it("asks before it stops, with the name to remove from the account page, and keeps file sync on for Cancel", async () => {
  const { flow, record, questions } = await press("stop", { answer: false });

  expect(questions).toEqual([
    {
      title: "zotlit-pane-stop-title",
      message: "zotlit-pane-stop-message Zotero on old-mac",
      confirm: "zotlit-pane-stop-confirm",
      cancel: "zotlit-pane-sync-cancel",
    },
  ]);
  expect({ flow: flow._tag, record }).toEqual({
    flow: "InUse",
    record: RECORD,
  });
});

it("stops file sync after the answer", async () => {
  expect(await press("stop")).toMatchObject({
    flow: { _tag: "Idle" },
    record: undefined,
  });
});

it("turns file sync on again in Zotero, on the same server, and shows it on", async () => {
  expect(await press("turnOn", { enabled: false })).toMatchObject({
    settings: SETTINGS,
    flow: { _tag: "InUse", enabled: true },
  });
});
