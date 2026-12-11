// Opens files of the maintainer's online library from Zotero storage with the
// source that the phone runs (makeZoteroStorage), Node's fetch in place of the
// page's fetch and requestUrl. Read-only. It prints sizes, statuses and
// whether the md5 matches: no key, no address, no file name, no item key.
//
//   varlock run --path ~/.config/varlock-zotlit --inject vars \
//     --filter ZOTERO_API_KEY -- node apps/obsidian/scripts/zotero-storage-live.ts
import { Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { createHash } from "node:crypto";

import { makeZoteroStorage } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import {
  collectWhole,
  Md5,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { WEB_API_ORIGIN } from "@zotlit/zotero-api";

const key = process.env["ZOTERO_API_KEY"]?.trim();
if (!key)
  throw new Error(
    "ZOTERO_API_KEY is not set; run: varlock run --path ~/.config/varlock-zotlit --inject vars --filter ZOTERO_API_KEY -- node apps/obsidian/scripts/zotero-storage-live.ts",
  );
const headers = { "Zotero-API-Key": key, "Zotero-API-Version": "3" };

interface Attachment {
  readonly key: string;
  readonly links?: { readonly enclosure?: { readonly length?: number } };
  readonly data: {
    readonly linkMode?: string;
    readonly contentType?: string;
    readonly md5?: string | null;
  };
}

const LINK_MODES: Record<string, number> = {
  imported_file: 0,
  imported_url: 1,
};

async function read<A>(path: string): Promise<A> {
  const response = await fetch(`${WEB_API_ORIGIN}${path}`, {
    headers,
    redirect: "error",
  });
  if (!response.ok)
    throw new Error(
      `The Web API answered ${response.status} to ${path}; check that ZOTERO_API_KEY can read the library and its files`,
    );
  return (await response.json()) as A;
}

const { userID } = await read<{ userID: number }>("/keys/current");
const pdfs: Attachment[] = [];
for (let start = 0; ; start += 100) {
  const page = await read<Attachment[]>(
    `/users/${userID}/items?itemType=attachment&limit=100&start=${start}`,
  );
  pdfs.push(
    ...page.filter(
      ({ data }) =>
        data.contentType === "application/pdf" && typeof data.md5 === "string",
    ),
  );
  if (page.length < 100) break;
}
const stored = pdfs.filter(({ links }) => links?.enclosure !== undefined);
const elsewhere = pdfs.find(
  ({ links, data }) =>
    links?.enclosure === undefined && data.linkMode === "imported_file",
);

const program = Effect.gen(function* () {
  const lines = [
    `PDFs with an md5: ${pdfs.length}; in Zotero storage: ${stored.length}`,
  ];
  const files = yield* HttpClient.HttpClient;
  const storage = yield* makeZoteroStorage({ fetch, files });
  const access = { apiKey: Redacted.make(key), baseUrl: WEB_API_ORIGIN };
  const locate = Effect.fnUntraced(function* (item: Attachment) {
    const md5 = yield* Schema.decodeEffect(Md5)(item.data.md5 ?? "");
    return yield* storage.locate(access, {
      library: { type: "users", id: userID },
      key: item.key,
      linkMode: LINK_MODES[item.data.linkMode ?? ""] ?? null,
      file: { md5, size: null },
      name: "file.pdf",
    });
  });
  if (elsewhere !== undefined) {
    const answer = yield* locate(elsewhere);
    lines.push(
      `a stored PDF with no file in Zotero storage: ${answer.kind === "unavailable" ? answer.reason.kind : answer.kind}`,
    );
  }
  let downloaded = false;
  for (const [index, item] of stored.entries()) {
    const answer = yield* locate(item);
    if (answer.kind === "unavailable") {
      lines.push(`#${index + 1}: ${answer.reason.kind}`);
      continue;
    }
    const listed = item.links?.enclosure?.length ?? null;
    lines.push(
      `#${index + 1}: file, size by HEAD ${answer.source.size}, enclosure length ${listed}`,
    );
    if (downloaded || answer.source.kind !== "whole") continue;
    const bytes = yield* collectWhole(answer.source);
    const hash = createHash("md5").update(bytes).digest("hex");
    lines.push(
      `#${index + 1}: downloaded ${bytes.byteLength} bytes, md5 ${hash === item.data.md5 ? "equal" : "differs"}`,
    );
    downloaded = true;
  }
  return lines;
});

const lines = await Effect.runPromise(
  program.pipe(Effect.provide(FetchHttpClient.layer)),
);
process.stdout.write(`${lines.join("\n")}\n`);
