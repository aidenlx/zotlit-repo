import { expect, it } from "@effect/vitest";
import { Effect, Equal, Redacted } from "effect";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type {
  WebApiAccess,
  ZoteroStorage,
} from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import { viewOf } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import type { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";

import { zoteroStorageSource } from "#obsidian/file-sync.ts";

const OLD = Redacted.make("the-old-key");
const NEW = Redacted.make("the-new-key");

type Located = Effect.Success<ReturnType<ZoteroStorage["locate"]>>;
const FILE = stubService<Extract<Located, { kind: "file" }>>("File", {
  kind: "file",
});
const REFUSED: Located = {
  kind: "unavailable",
  reason: { kind: "no-file-access" },
};

const located = (accepted: Redacted.Redacted, renewed: WebApiAccess | null) => {
  const reads = stubService<LibrarySource["Service"]["reads"]>("ZoteroReads", {
    SourceIdentity: (() =>
      Effect.succeed({
        kind: "web-api",
        id: "web-api:42",
        userID: 42,
        username: "ada",
      })) as LibrarySource["Service"]["reads"]["SourceIdentity"],
    AttachmentFile: (() =>
      Effect.succeed(
        null,
      )) as LibrarySource["Service"]["reads"]["AttachmentFile"],
    AttachmentSources: (() =>
      Effect.succeed({
        annotations: [],
        attachments: [],
        parentItems: [],
        tagsByItemID: new Map(),
        username: null,
      })) as LibrarySource["Service"]["reads"]["AttachmentSources"],
  });
  const library = stubService<LibrarySource["Service"]>("LibrarySource", {
    reads,
    webApi: Effect.succeed({ apiKey: OLD, baseUrl: "https://zotero.test" }),
    renewWebApi: () => Effect.succeed(renewed),
  });
  const storage: ZoteroStorage = {
    locate: ({ apiKey }) =>
      Effect.succeed(Equal.equals(apiKey, accepted) ? FILE : REFUSED),
  };
  return zoteroStorageSource(library, storage).locate({
    key: "ABCD2345",
    groupID: null,
  });
};

it.effect(
  "opens a file of Zotero storage with the new key of the account after Zotero refused the old one, and tells the refusal when there is no new key",
  () =>
    Effect.gen(function* () {
      const renewed = { apiKey: NEW, baseUrl: "https://zotero.test" };
      expect([
        yield* located(NEW, renewed),
        yield* located(NEW, null),
        yield* located(Redacted.make("another-key"), renewed),
      ]).toEqual([FILE, REFUSED, REFUSED]);
    }),
);

it.effect(
  "tells that Zotero storage is out of reach, and asks for no key, while the account does not answer",
  () =>
    Effect.gen(function* () {
      const storage = zoteroStorageSource(
        stubService<LibrarySource["Service"]>("LibrarySource", {
          webApi: Effect.succeed(null),
          view: Effect.succeed(
            viewOf({
              selected: "web-api",
              status: {
                kind: "no-account-key",
                state: { kind: "unavailable", reason: { kind: "offline" } },
              },
              replace: null,
              removal: false,
            }),
          ),
        }),
        stubService<ZoteroStorage>("ZoteroStorage", {}),
      );
      expect([
        yield* storage.need,
        yield* storage.locate({ key: "ABCD2345", groupID: null }),
      ]).toEqual([null, { kind: "unavailable", reason: { kind: "offline" } }]);
    }),
);
