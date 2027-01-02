import type { ZoteroPrefSnapshot } from "#core/zotero-pref/service.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Option } from "effect";
import type { HttpClientRequest } from "effect/http";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import { PROTOCOL_VERSION } from "@zotlit/protocol";
import type {
  CompletePaperDetailsResponse,
  UndoPaperDetailsResponse,
} from "@zotlit/protocol";

import { layerZoteroPaperDetails } from "./paper-details.ts";

import { ZoteroPref } from "#core/zotero-pref/service.ts";
import { ZoteroPaperDetails } from "#obsidian/zotero-files/paper-details.ts";

const FILE = "FGRE2345g17";

type Answer = Response | "closed" | "working";

const setup = (answer: Answer, pref: Partial<ZoteroPrefSnapshot> = {}) => {
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const layer = layerZoteroPaperDetails.pipe(
    Layer.provide([
      Layer.succeed(
        ZoteroHttp,
        HttpClient.make(
          Effect.fnUntraced(function* (request) {
            requests.push(request);
            if (answer === "working") return yield* Effect.never;
            if (answer === "closed")
              return yield* new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({ request }),
              });
            return HttpClientResponse.fromWeb(request, answer);
          }),
        ),
      ),
      Layer.mock(ZoteroPref, {
        current: Effect.succeed(
          stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
            httpPort: 23119,
            sourceId: "0a1b2c3d",
            ...pref,
          }),
        ),
      }),
    ]),
  );
  const complete = ZoteroPaperDetails.use((details) =>
    Option.getOrThrow(details).complete(FILE, { source: "file" }),
  ).pipe(Effect.provide(layer));
  const undo = ZoteroPaperDetails.use((details) =>
    Option.getOrThrow(details).undo(FILE),
  ).pipe(Effect.provide(layer));
  const sent = () =>
    requests.map(({ url, body }) => ({
      path: new URL(url).pathname,
      body:
        body._tag === "Uint8Array"
          ? (JSON.parse(new TextDecoder().decode(body.body)) as unknown)
          : undefined,
    }));
  return { requests, sent, complete, undo };
};

it.effect("asks the Companion to complete the details of a file", () =>
  Effect.gen(function* () {
    const paper: CompletePaperDetailsResponse = {
      status: "done",
      attachmentKey: FILE,
      filename: "Gur - 2024.pdf",
      renamed: true,
      canUndo: true,
      parent: {
        key: "PAPR2345g17",
        itemType: "journalArticle",
        title: "AI in policy-making",
        creators: [
          { creatorType: "author", firstName: "Tamar", lastName: "Gur" },
        ],
        date: "2024-10-30",
        publicationTitle: "Frontiers",
      },
    };
    const { complete, requests, sent } = setup(Response.json(paper));
    const answer = yield* complete;
    expect(answer).toEqual(paper);
    expect(sent()).toEqual([
      {
        path: "/zotlit/paper-details/complete",
        body: { attachmentKey: FILE, from: { source: "file" } },
      },
    ]);
    expect(requests[0]!.headers).toMatchObject({
      "x-zotlit-protocol-version": String(PROTOCOL_VERSION),
      "x-zotlit-source-id": "0a1b2c3d",
    });
  }),
);

it.effect("asks the Companion to undo", () =>
  Effect.gen(function* () {
    const refused: UndoPaperDetailsResponse = {
      status: "refused",
      reason: "changed-or-expired",
    };
    const { undo, sent } = setup(Response.json(refused));
    const answer = yield* undo;
    expect(answer).toEqual(refused);
    expect(sent()).toEqual([
      { path: "/zotlit/paper-details/undo", body: { attachmentKey: FILE } },
    ]);
  }),
);

it.effect.each<{
  why: string;
  answer: Answer;
  pref?: Partial<ZoteroPrefSnapshot>;
  reason: string;
}>([
  { why: "Zotero is closed", answer: "closed", reason: "unreachable" },
  {
    why: "the folder of Zotero is unknown",
    answer: "closed",
    pref: { sourceId: null },
    reason: "unreachable",
  },
  {
    why: "the Companion is from before this request",
    answer: new Response("No endpoint found", { status: 404 }),
    reason: "refused",
  },
  {
    why: "the answer is not from the Companion",
    answer: Response.json({}),
    reason: "refused",
  },
])("tells that $why", ({ answer, pref, reason }) =>
  Effect.gen(function* () {
    const error = yield* Effect.flip(setup(answer, pref).complete);
    expect(error.reason).toBe(reason);
  }),
);

it.effect("stops the wait when Zotero works for too long", () =>
  Effect.gen(function* () {
    const waiting = yield* Effect.forkChild(
      Effect.flip(setup("working").complete),
    );
    yield* TestClock.adjust("119 seconds");
    expect(waiting.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 second");
    const error = yield* Fiber.join(waiting);
    expect(error.reason).toBe("timed-out");
  }),
);
