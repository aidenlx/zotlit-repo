import { Effect, Layer, PubSub, Stream } from "effect";
import { request } from "node:http";
import { describe, it } from "vitest";

import type { ContractZotero } from "@zotlit/annotations/__fixtures__/send-target/contract.ts";
import { CONTRACT } from "@zotlit/annotations/__fixtures__/send-target/contract.ts";
import { localApiOver } from "@zotlit/annotations/__fixtures__/send-target/local-api.ts";
import { localZotero } from "@zotlit/annotations/obsidian/annotation-repository/online/local-zotero.ts";
import { itemCopy } from "@zotlit/annotations/obsidian/annotation-repository/online/units.ts";
import { layerFakeFetch } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import { layerZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import { inMemoryCredentials } from "@zotlit/plugin-services/obsidian/zotero-local-api/__fixtures__.ts";

import {
  api,
  baseUrl,
  debuggerPort,
  registerPairedRun,
  serverID,
} from "./paired-run-fixture.ts";
import {
  grantRememberedKey,
  openZoteroRdp,
  zoteroFetch,
} from "./paired-zotero.ts";

function loseAnswer(input: RequestInfo | URL, init?: RequestInit) {
  const { method, headers, body } = new Request(input, init);
  const { promise, reject } = Promise.withResolvers<Response>();
  void new Response(body).text().then((text) => {
    const sent = request(new URL(input as string | URL), {
      method,
      headers: Object.fromEntries(headers),
    });
    sent.on("error", reject);
    sent.on("finish", () => sent.destroy(new Error("The connection broke")));
    sent.end(text);
  });
  return promise;
}

const pairedZotero = Effect.gen(function* () {
  const rdp = yield* Effect.acquireDisposable(
    Effect.promise(() => openZoteroRdp(debuggerPort!)),
  );
  const run = (body: string) =>
    Effect.promise(() => rdp.json<unknown>(`(async () => { ${body} })()`));
  const key = yield* Effect.promise(() =>
    grantRememberedKey(api, rdp, { serverID, appName: "ZotLit for Obsidian" }),
  );
  let loses = false;
  const fetching: typeof fetch = async (input, init) => {
    if (!loses || (init?.method ?? "GET") === "GET") return fetch(input, init);
    loses = false;
    return loseAnswer(input, init);
  };
  const local = yield* localApiOver({
    http: layerZoteroHttp.pipe(Layer.provide(layerFakeFetch(fetching))),
    port: Number(new URL(api).port),
    credentials: inMemoryCredentials({ serverID, key }),
  });
  const wakes = yield* PubSub.unbounded<void>();
  const contract: ContractZotero = {
    target: serverID,
    sendTarget: yield* localZotero(local, Stream.fromPubSub(wakes)),
    wake: PubSub.publish(wakes, undefined),
    tick: Effect.sleep("100 millis"),
    item: (itemKey) =>
      Effect.promise(async () => {
        const reply = await zoteroFetch(api, `users/0/items/${itemKey}`, {
          headers: { "Zotero-Server-ID": serverID },
        });
        if (reply.status === 404) return null;
        return itemCopy((await reply.json()) as Parameters<typeof itemCopy>[0]);
      }),
    trash: (itemKey) =>
      run(`const { userLibraryID } = Zotero.Libraries;
        const item = Zotero.Items.getByLibraryAndKey(userLibraryID, "${itemKey}");
        await Zotero.Items.trashTx([item.id]);
        return true;`),
    renameTag: (from, to) =>
      run(`const { userLibraryID } = Zotero.Libraries;
        await Zotero.Tags.rename(userLibraryID, "${from}", "${to}");
        return true;`),
    loseNextAnswer: Effect.sync(() => {
      loses = true;
    }),
    staysAfterSync: (itemKey) =>
      Effect.map(
        run(`return await Zotero.DB.valueQueryAsync(
          "SELECT COUNT(*) FROM syncDeleteLog WHERE key = ?", "${itemKey}");`),
        (count) => count === 0,
      ),
  };
  return contract;
});

describe.skipIf(!baseUrl)("the unsent annotations go to a real Zotero", () => {
  registerPairedRun();

  it.each(Object.entries(CONTRACT))("%s", (_title, run) =>
    Effect.runPromise(
      Effect.scoped(Effect.flatMap(pairedZotero, (zotero) => run(zotero))),
    ),
  );
});
