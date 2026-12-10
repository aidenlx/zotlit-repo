import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import { CslItem } from "./object.ts";
import { Source } from "./source.ts";

const PATH = "/better-bibtex/json-rpc";

export const BETTER_CSL_JSON = "f4b52ab0-f878-4556-85a0-c7aeedd09dfc";

const RpcError = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  error: Schema.StructWithRest(
    Schema.Struct({ code: Schema.Int, message: Schema.String }),
    [Schema.Record(Schema.String, Schema.Unknown)],
  ),
  id: Schema.Null,
});

const answer = <Result extends Schema.Top>(result: Result) =>
  Schema.Union([
    Schema.Struct({
      jsonrpc: Schema.Literal("2.0"),
      result,
      id: Schema.NullOr(Schema.Int),
    }),
    RpcError,
  ]);

const call = <const Method extends string, Params extends Schema.Top>(
  method: Method,
  params: Params,
) =>
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    method: Schema.Literal(method),
    params,
    id: Schema.Int,
  });

const dispatch = [
  "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:717",
  "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:736",
  "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:741",
  "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:770",
  "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:773",
  "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:735",
  "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:754",
  "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:759",
  "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:788",
  "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:791",
];

export const BetterBibtex = HttpApiGroup.make("betterBibtex").add(
  HttpApiEndpoint.post("ready", PATH, {
    payload: call("api.ready", Schema.Tuple([])),
    success: answer(Schema.Record(Schema.String, Schema.Unknown)),
  }).annotate(Source, [
    ...dispatch,
    "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:785",
    "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:691",
    "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:680",
    "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:803",
    "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:709",
    "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:698",
  ]),
  HttpApiEndpoint.post("citationKey", PATH, {
    payload: call(
      "item.citationkey",
      Schema.Tuple([Schema.Array(Schema.String)]),
    ),
    success: answer(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
  }).annotate(Source, [
    ...dispatch,
    "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:419",
    "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:441",
    "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:443",
    "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:450",
    "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:433",
    "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:455",
    "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:457",
    "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:464",
  ]),
  HttpApiEndpoint.post("export", PATH, {
    payload: call(
      "item.export",
      Schema.Tuple([
        Schema.Array(Schema.String),
        Schema.Literal(BETTER_CSL_JSON),
        Schema.Int,
      ]),
    ),
    success: answer(Schema.fromJsonString(Schema.Array(CslItem))),
  }).annotate(Source, [
    ...dispatch,
    "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:527",
    "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:558",
    "zotero-better-bibtex@v9.0.28:content/json-rpc.ts:561",
    "zotero-better-bibtex@v9.0.28:content/translators.ts:140",
    "zotero-better-bibtex@v9.0.28:translators/Better CSL JSON.json:2",
    "zotero-better-bibtex@v9.0.28:translators/csl/csl.ts:74",
    "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:540",
    "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:571",
    "zotero-better-bibtex@v9.0.77:content/json-rpc.ts:574",
    "zotero-better-bibtex@v9.0.77:content/translators.ts:161",
    "zotero-better-bibtex@v9.0.77:translators/Better CSL JSON.json:2",
    "zotero-better-bibtex@v9.0.77:translators/csl/csl.ts:80",
  ]),
);
