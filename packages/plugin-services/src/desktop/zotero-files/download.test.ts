import type { ZoteroPrefSnapshot } from "#core/zotero-pref/service.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import type { HttpClientRequest } from "effect/http";
import { HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import type { AttachmentSyncState } from "@zotlit/db";
import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { ProgressNotice } from "@zotlit/obsidian-kit/notifier.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import type { FileDownloadResponse } from "@zotlit/protocol";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";

import { layerZoteroFileDownload, ZoteroFileDownload } from "./download.ts";

import { ZoteroPref } from "#core/zotero-pref/service.ts";

const PAPER = "PAPR2345";
const FIGURE = "FGRE2345g17";
const REREAD_ONLY = "PRES2345";
const TOKEN = "test-token";

type Downloading = FileDownloadResponse["downloading"];
type Answer = Downloading | Response;

const setup = ({
  answers,
  pref,
  token = TOKEN,
  unreadable = false,
  onRequest = () => {},
}: {
  answers: readonly Answer[];
  pref?: Partial<ZoteroPrefSnapshot>;
  token?: string | null;
  unreadable?: boolean;
  onRequest?: () => void;
}) => {
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const notices: NoticeContent[] = [];
  const open = { count: 0 };
  const database = { refreshes: 0 };
  const layer = layerZoteroFileDownload.pipe(
    Layer.provide([
      Layer.succeed(
        ZoteroHttp,
        HttpClient.make(
          Effect.fnUntraced(function* (request) {
            const answer =
              answers[Math.min(requests.length, answers.length - 1)]!;
            requests.push(request);
            onRequest();
            if (answer instanceof Response)
              return HttpClientResponse.fromWeb(request, answer);
            if (answer.length > 0) yield* Effect.sleep("1 second");
            return HttpClientResponse.fromWeb(
              request,
              Response.json({ downloading: answer }),
            );
          }),
        ),
      ),
      Layer.mock(ZoteroPref, {
        get: () => Effect.succeed(token ?? undefined),
        current: Effect.succeed(
          stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
            httpPort: 23119,
            sourceId: "0a1b2c3d",
            ...pref,
          }),
        ),
      }),
      Layer.succeed(
        PluginHost,
        stubService<PluginHost["Service"]>("PluginHost", {
          version: "2.3.0",
        }),
      ),
      Layer.mock(ZoteroReads, {
        reads: stubService<ZoteroReadsApi>("ZoteroReadsApi", {}),
        refresh: unreadable
          ? Effect.fail(DbUnavailable.make({ message: "locked" }))
          : Effect.sync(() => (database.refreshes += 1)),
        snapshot: Effect.sync(() =>
          stubService<ZoteroReadsApi>("ZoteroReadsApi", {
            AttachmentSyncStates: (({ attachmentKeys }) =>
              Effect.succeed(
                new Map(
                  attachmentKeys.map((key) => [
                    key,
                    { ...IN_SYNC, syncedMd5: `read ${database.refreshes}` },
                  ]),
                ),
              )) as ZoteroReadsApi["AttachmentSyncStates"],
          }),
        ),
      }),
      Layer.mock(Notifier, {
        progress: Effect.acquireRelease(
          Effect.sync((): ProgressNotice => {
            open.count += 1;
            return {
              setMessage: (message) =>
                Effect.sync(() => {
                  if (typeof message !== "string") notices.push(message);
                }),
            };
          }),
          () => Effect.sync(() => (open.count -= 1)),
        ),
      }),
    ]),
  );
  const downloadAndReturnRereadKeys = (...keys: string[]) =>
    ZoteroFileDownload.use((service) =>
      service.download(keys, [...keys, REREAD_ONLY]),
    ).pipe(
      Effect.tap((records) =>
        Effect.sync(() => {
          for (const { syncedMd5 } of records.values())
            expect(syncedMd5).toBe("read 1");
        }),
      ),
      Effect.map((records) => [...records.keys()]),
      Effect.provide(layer),
    );
  const asked = () =>
    requests.map(({ body }) =>
      body._tag === "Uint8Array"
        ? (JSON.parse(new TextDecoder().decode(body.body)) as unknown)
        : undefined,
    );
  return { requests, asked, notices, open, downloadAndReturnRereadKeys };
};

const IN_SYNC: AttachmentSyncState = {
  key: PAPER,
  syncState: 2,
  linkMode: 0,
  path: "storage:paper.pdf",
  syncedMd5: null,
  serverMd5: null,
};
const coming = (key: string, percent = 0) => ({ key, percent });
const NO_COMPANION = new Response("No endpoint found", { status: 404 });

it.effect("waits for the files that come, then reads the library again", () =>
  Effect.gen(function* () {
    const { downloadAndReturnRereadKeys, requests, asked, notices, open } =
      setup({
        answers: [[coming(PAPER), coming(FIGURE)], [coming(FIGURE, 50)], []],
      });
    const waiting = yield* Effect.forkChild(
      downloadAndReturnRereadKeys(PAPER, FIGURE),
    );
    yield* TestClock.adjust("1 second");
    expect(open.count).toBe(1);
    yield* TestClock.adjust("1 second");
    const readAgain = yield* Fiber.join(waiting);
    expect(readAgain).toEqual([PAPER, FIGURE, REREAD_ONLY]);
    expect(asked()).toEqual([
      { files: [PAPER, FIGURE], start: true },
      { files: [PAPER, FIGURE], start: false },
      { files: [FIGURE], start: false },
    ]);
    const { url, headers } = requests[0]!;
    expect(new URL(url).pathname).toBe("/zotlit/v1/files/download");
    expect(headers).toMatchObject({
      "x-zotlit-client-version": "2.3.0",
      authorization: `Bearer ${TOKEN}`,
    });
    expect(notices.map(({ progress }) => progress)).toEqual([
      "indeterminate",
      { value: 150, max: 200 },
    ]);
    expect(open.count).toBe(0);
  }),
);

it.effect("reads the library again when Zotero ended at once", () =>
  Effect.gen(function* () {
    const { downloadAndReturnRereadKeys, notices } = setup({ answers: [[]] });
    const readAgain = yield* downloadAndReturnRereadKeys(PAPER);
    expect(readAgain).toEqual([PAPER, REREAD_ONLY]);
    expect(notices).toEqual([]);
  }),
);

it.effect.each<{ why: string } & Parameters<typeof setup>[0]>([
  {
    why: "the Companion is from before this request",
    answers: [NO_COMPANION],
  },
  { why: "the answer is not from the Companion", answers: [Response.json({})] },
  {
    why: "the folder of Zotero is unknown",
    answers: [[]],
    pref: { httpPort: null },
  },
  {
    why: "the Zotero database does not answer",
    answers: [[]],
    unreadable: true,
  },
])("gives no records when $why", (zotero) =>
  Effect.gen(function* () {
    const { downloadAndReturnRereadKeys, notices } = setup(zotero);
    const readAgain = yield* downloadAndReturnRereadKeys(PAPER);
    expect(readAgain).toEqual([]);
    expect(notices).toEqual([]);
  }),
);

it.effect("gives up when no download moves for a minute", () =>
  Effect.gen(function* () {
    const { downloadAndReturnRereadKeys, requests } = setup({
      answers: [[coming(PAPER, 1)], [coming(PAPER, 2)]],
    });
    const waiting = yield* Effect.forkChild(downloadAndReturnRereadKeys(PAPER));
    yield* TestClock.adjust("61 seconds");
    expect(waiting.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 second");
    const readAgain = yield* Fiber.join(waiting);
    expect(readAgain).toEqual([PAPER, REREAD_ONLY]);
    expect(requests).toHaveLength(62);
  }),
);

it.effect("stops when the Companion goes away during a download", () =>
  Effect.gen(function* () {
    const { downloadAndReturnRereadKeys, requests } = setup({
      answers: [[coming(PAPER, 1)], NO_COMPANION],
    });
    const waiting = yield* Effect.forkChild(downloadAndReturnRereadKeys(PAPER));
    yield* TestClock.adjust("1 second");
    const readAgain = yield* Fiber.join(waiting);
    expect(readAgain).toEqual([PAPER, REREAD_ONLY]);
    expect(requests).toHaveLength(2);
  }),
);

it.effect("Cancel ends the wait as cancelled", () =>
  Effect.gen(function* () {
    const { downloadAndReturnRereadKeys, notices, open } = setup({
      answers: [[coming(FIGURE, 1)]],
    });
    const waiting = yield* Effect.forkChild(
      downloadAndReturnRereadKeys(PAPER, FIGURE),
    );
    yield* TestClock.adjust("1 second");
    notices[0]!.actions![0]!.run();
    const end = yield* Effect.flip(Fiber.join(waiting));
    expect(end._tag).toBe("ZoteroDownloadCancelled");
    expect(open.count).toBe(0);
  }),
);

it.effect("Cancel counts at the moment when the last file came", () =>
  Effect.gen(function* () {
    const { downloadAndReturnRereadKeys, notices, requests } = setup({
      answers: [[coming(PAPER, 99)], []],
      onRequest: () => {
        if (requests.length === 2) notices[0]!.actions![0]!.run();
      },
    });
    const waiting = yield* Effect.forkChild(downloadAndReturnRereadKeys(PAPER));
    yield* TestClock.adjust("1 second");
    const end = yield* Effect.flip(Fiber.join(waiting));
    expect(end._tag).toBe("ZoteroDownloadCancelled");
  }),
);
