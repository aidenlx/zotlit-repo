import type { CliData } from "obsidian";

import { Effect, Schema } from "effect";
import { isAbsolute } from "node:path";

import { queryDecoder } from "#worker/item-query/decode.ts";
import { DecodedQuery } from "@zotlit/zotero-reads/contract/query-codec.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";

export function workerQuery(params: CliData = {}): DecodedQuery {
  const query = Effect.runSync(queryDecoder(isAbsolute)(cliInput(params)));
  return Schema.decodeSync(DecodedQuery)(
    Schema.encodeSync(DecodedQuery)(query),
  );
}
