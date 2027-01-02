import { Effect, Layer, ManagedRuntime, Redacted } from "effect";
import { HttpApi } from "effect/http-api";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { CLIENT_VERSION_HEADER } from "@zotlit/cloud-contract";
import { CompanionApi } from "@zotlit/protocol";
import type { CompletePaperDetailsResponse } from "@zotlit/protocol";

vi.hoisted(() => vi.stubGlobal("Localization", class {}));

import { layerCompanionApi } from "./companion-api.ts";

import { PaperDetails } from "#kit/paper-details.ts";
import { ZoteroPrefs } from "#kit/prefs.ts";
import { StoredFiles } from "#kit/stored-files.ts";
import { WalCheckpoint } from "#notify/freshness.ts";

const CLIENT_VERSION = "2.3.0";
const TOKEN = "test-token";

const PATHS = new Map<string, string>();
HttpApi.reflect(CompanionApi, {
  onGroup() {},
  onEndpoint({ endpoint }) {
    PATHS.set(endpoint.identifier, endpoint.path);
  },
});

const DONE: CompletePaperDetailsResponse = {
  status: "done",
  attachmentKey: "FGRE2345",
  filename: "Gur - 2024.pdf",
  renamed: true,
  canUndo: true,
  parent: {
    key: "PAPR2345",
    itemType: "journalArticle",
    title: "AI in policy-making",
    creators: [{ creatorType: "author", firstName: "Tamar", lastName: "Gur" }],
    date: "2024-10-30",
    publicationTitle: "Frontiers",
  },
};

let runtime: ManagedRuntime.ManagedRuntime<never, never>;

beforeEach(async () => {
  vi.stubGlobal("Zotero", { Server: { Endpoints: {} }, debug: () => {} });
  const details: PaperDetails["Service"] = {
    complete: () => Effect.succeed(DONE),
    undo: () =>
      Effect.succeed({
        status: "undone",
        attachmentKey: "FGRE2345",
        filename: "scan.pdf",
      }),
  };
  runtime = ManagedRuntime.make(
    layerCompanionApi(CLIENT_VERSION).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(PaperDetails, details),
          Layer.mock(StoredFiles, {
            find: (key) =>
              Effect.succeed(
                key === "FGRE2345"
                  ? {
                      markedToDownload: Effect.succeed(false),
                      librarySyncsFiles: Effect.succeed(true),
                      downloading: Effect.succeed(false),
                      percentDownloaded: Effect.succeed(0),
                      download: Effect.succeed("no file" as const),
                    }
                  : undefined,
              ),
          }),
          Layer.mock(WalCheckpoint, { writeChanges: Effect.void }),
          Layer.mock(ZoteroPrefs, {
            read: () => undefined,
            companionToken: Effect.succeed(Redacted.make(TOKEN)),
          }),
        ),
      ),
    ),
  );
  await runtime.context();
});

afterEach(async () => {
  await runtime.dispose();
  vi.unstubAllGlobals();
});

async function post(
  endpoint: "complete" | "undo" | "download",
  { data, headers = {} }: { data: unknown; headers?: Record<string, string> },
) {
  const path = PATHS.get(endpoint)!;
  const answer = await new Zotero.Server.Endpoints[path]!().init({
    headers: {
      "content-type": "application/json",
      [CLIENT_VERSION_HEADER]: CLIENT_VERSION,
      authorization: `Bearer ${TOKEN}`,
      ...headers,
    },
    data,
  });
  if (typeof answer === "number") return { status: answer, body: undefined };
  const [status, , text] = answer;
  return { status, body: JSON.parse(text) as unknown };
}

const COMPLETE = { attachmentKey: "FGRE2345", from: { source: "file" } };

it("serves a valid request through the registered endpoint", async () => {
  expect(await post("complete", { data: COMPLETE })).toEqual({
    status: 200,
    body: DONE,
  });
  expect(Zotero.Server.Endpoints[PATHS.get("complete")!]).toBeDefined();
});

it("serves files/download through the registered endpoint", async () => {
  const answer = await post("download", {
    data: { files: ["FGRE2345"], start: false },
  });
  expect(answer).toEqual({ status: 200, body: { downloading: [] } });
  expect(PATHS.get("download")).toBe("/zotlit/v1/files/download");
});

it("answers 400 when the payload does not match the contract", async () => {
  const answer = await post("complete", { data: { attachmentKey: "bad" } });
  expect(answer.status).toBe(400);
  expect(answer.body).toMatchObject({ code: "invalid_request", status: 400 });
});

it("answers 401 when the token is not valid", async () => {
  const answer = await post("complete", {
    data: COMPLETE,
    headers: { authorization: "Bearer wrong-token" },
  });
  expect(answer.status).toBe(401);
  expect(answer.body).toMatchObject({ code: "unauthorized", status: 401 });
});

it("answers 426 when the client is older than the minimum", async () => {
  const answer = await post("complete", {
    data: COMPLETE,
    headers: { [CLIENT_VERSION_HEADER]: "0.0.0" },
  });
  expect(answer.status).toBe(426);
  expect(answer.body).toMatchObject({
    code: "client_update_required",
    status: 426,
    minimum_version: CLIENT_VERSION,
  });
});
