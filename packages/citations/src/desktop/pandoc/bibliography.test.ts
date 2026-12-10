import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { regex } from "@zotlit/config/regex";
import type { CslItemData } from "@zotlit/db";
import { fakeFetchClient } from "@zotlit/plugin-kernel/__fixtures__/fake-fetch.ts";
import {
  withZoteroHeaders,
  ZoteroHttp,
} from "@zotlit/plugin-kernel/zotero-http.ts";

import type {
  BibliographyItemRef,
  BibliographyPorts,
  BibliographyResult,
} from "./bibliography.ts";
import {
  fetchBibliography as fetchEffect,
  LOCAL_API_PREF,
} from "./bibliography.ts";

const fetchBibliography = (
  refs: readonly BibliographyItemRef[],
  deps: BibliographyPorts & { http: ZoteroHttp["Service"] },
) => fetchEffect(refs, deps).pipe(Effect.provideService(ZoteroHttp, deps.http));

const DEFAULT_HTTP_PORT = 23_119;
const ORIGIN = `http://127.0.0.1:${DEFAULT_HTTP_PORT}`;
const RPC_URL = `${ORIGIN}/better-bibtex/json-rpc`;

const LIBRARY_ROUTE = regex("/api/(?<library>users/0|groups/\\d+)/");

const DOE: BibliographyItemRef = {
  itemKey: "AAAA1111",
  libraryID: 1,
  groupID: null,
};
const LEE: BibliographyItemRef = {
  itemKey: "BBBB2222",
  libraryID: 5,
  groupID: 42,
};

function csl(id: string, title: string): CslItemData {
  return { id, type: "article-journal", title };
}

interface Fixture {
  rpc?: Record<string, unknown>;
  rpcError?: { method: string; message: string };
  api?: Record<string, { key: string; csljson: CslItemData[] }[]>;
  apiStatus?: number;
  localApiEnabled?: boolean;
  zoteroClosed?: boolean;
  apiStalls?: boolean;
}

interface Call {
  url: string;
  method: string;
  headers: Headers;
  body?: string;
  rpcMethod?: string;
}

function ports(
  fixture: Fixture,
  httpPort: number | null = DEFAULT_HTTP_PORT,
): BibliographyPorts & { calls: Call[]; http: ZoteroHttp["Service"] } {
  const calls: Call[] = [];
  const rpcUrl = `http://127.0.0.1:${httpPort}/better-bibtex/json-rpc`;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (fixture.zoteroClosed) throw new Error("ECONNREFUSED");
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body:
        init?.body === undefined || init.body === null
          ? undefined
          : await new Response(init.body).text(),
    };
    if (url === rpcUrl) {
      const { method, params } = JSON.parse(call.body ?? "{}") as {
        method: string;
        params: unknown[];
      };
      calls.push({ ...call, rpcMethod: method });
      if (fixture.rpcError?.method === method) {
        return Response.json({
          jsonrpc: "2.0",
          error: { code: -32602, message: fixture.rpcError.message },
          id: null,
        });
      }
      if (!fixture.rpc || !(method in fixture.rpc)) {
        return new Response("Endpoint does not exist", { status: 404 });
      }
      const answer = fixture.rpc[method];
      return Response.json({
        jsonrpc: "2.0",
        result:
          typeof answer === "function"
            ? (answer as (params: unknown[]) => unknown)(params)
            : answer,
        id: 1,
      });
    }
    calls.push(call);
    if (fixture.apiStalls) {
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("aborted", { cause: init.signal!.reason })),
        ),
      );
    }
    if (fixture.apiStatus !== undefined) {
      return new Response("Local API is not enabled", {
        status: fixture.apiStatus,
      });
    }
    const library = LIBRARY_ROUTE.exec(url)?.groups.library ?? "";
    const entries = fixture.api?.[library] ?? [];
    const requested = new Set(
      new URL(url).searchParams.get("itemKey")?.split(",") ?? [],
    );
    return Response.json(
      entries
        .filter((entry) => requested.has(entry.key))
        .map((entry) => ({
          key: entry.key,
          version: 1,
          library: library.startsWith("groups/")
            ? { type: "group", id: Number(library.slice("groups/".length)) }
            : { type: "user", id: 0 },
          csljson: JSON.stringify(entry.csljson),
        })),
    );
  };
  return {
    calls,
    http: withZoteroHeaders(fakeFetchClient(fetch)),
    httpPort,
    localApiEnabled: fixture.localApiEnabled ?? true,
  };
}

function entries(result: BibliographyResult): [string, string][] {
  if ("error" in result)
    throw new Error(`unexpected failure: ${result.error.code}`);
  return [...result.items].map(([indexedKey, item]) => [indexedKey, item.id]);
}

function titles(result: BibliographyResult): [string, unknown][] {
  if ("error" in result)
    throw new Error(`unexpected failure: ${result.error.code}`);
  return [...result.items].map(([indexedKey, item]) => [
    indexedKey,
    item["title"],
  ]);
}

function failure(result: BibliographyResult) {
  if (!("error" in result)) throw new Error("expected a failure");
  return result.error;
}

describe("fetchBibliography", () => {
  it.effect(
    "stops with zotero-timeout when Zotero takes the request and never answers",
    () =>
      Effect.gen(function* () {
        const deps = ports({ apiStalls: true });

        const fiber = yield* Effect.forkChild(fetchBibliography([DOE], deps));
        yield* TestClock.adjust("30 seconds");
        const result = yield* Fiber.join(fiber);

        expect(failure(result)).toEqual({
          code: "zotero-timeout",
          seconds: 30,
        });
        expect(deps.calls.map((call) => call.rpcMethod ?? "local-api")).toEqual(
          ["api.ready", "local-api"],
        );
      }),
  );

  it.effect(
    "reads the bibliography by key from the Zotero Local API, and asks Better BibTeX nothing, while the online library is the source",
    () =>
      Effect.gen(function* () {
        const deps = ports({
          rpc: {
            "api.ready": { zotero: "7.0.9", betterbibtex: "6.7.200" },
            "item.citationkey": { "1:AAAA1111": "doe2020" },
            "item.export": JSON.stringify([csl("doe2020", "Stale")]),
          },
          api: {
            "users/0": [
              { key: "AAAA1111", csljson: [csl("uri", "On Things")] },
            ],
          },
        });

        const result = yield* fetchBibliography([DOE], {
          ...deps,
          localLibraryIDs: false,
        });

        expect(titles(result)).toEqual([["AAAA1111", "On Things"]]);
        expect(deps.calls.some((call) => call.url === RPC_URL)).toBe(false);
      }),
  );

  it.effect("prefers Better BibTeX when its endpoint answers", () =>
    Effect.gen(function* () {
      const deps = ports({
        rpc: {
          "api.ready": { zotero: "7.0.9", betterbibtex: "6.7.200" },
          "item.citationkey": { "1:AAAA1111": "doe2020" },
          "item.export": JSON.stringify([csl("doe2020", "On Things")]),
        },
        api: {
          "users/0": [{ key: "AAAA1111", csljson: [csl("uri", "Stale")] }],
        },
      });

      const result = yield* fetchBibliography([DOE], deps);

      expect(entries(result)).toEqual([["AAAA1111", "doe2020"]]);
      expect("source" in result && result.source).toBe("better-bibtex");
      expect(deps.calls.every((call) => call.url === RPC_URL)).toBe(true);
    }),
  );

  it.effect("uses the Zotero HTTP port supplied by the selected profile", () =>
    Effect.gen(function* () {
      const httpPort = 45_678;
      const deps = ports(
        {
          rpc: {
            "api.ready": {},
            "item.citationkey": { "1:AAAA1111": "doe2020" },
            "item.export": JSON.stringify([csl("doe2020", "On Things")]),
          },
        },
        httpPort,
      );

      yield* fetchBibliography([DOE], deps);

      expect(deps.calls).not.toHaveLength(0);
      expect(
        deps.calls.every((call) =>
          call.url.startsWith(`http://127.0.0.1:${httpPort}/`),
        ),
      ).toBe(true);
    }),
  );

  it.effect(
    "asks Better BibTeX for the Better CSL JSON translator, one library at a time",
    () =>
      Effect.gen(function* () {
        const deps = ports({
          rpc: {
            "api.ready": {},
            "item.citationkey": {
              "1:AAAA1111": "doe2020",
              "5:BBBB2222": "lee2023",
            },
            "item.export": JSON.stringify([
              csl("doe2020", "On Things"),
              csl("lee2023", "On Others"),
            ]),
          },
        });

        yield* fetchBibliography([DOE, LEE], deps);

        const exports = deps.calls
          .filter((call) => call.rpcMethod === "item.export")
          .map(
            (call) =>
              (JSON.parse(call.body ?? "{}") as { params: unknown[] }).params,
          );
        expect(exports).toEqual([
          [["doe2020"], "f4b52ab0-f878-4556-85a0-c7aeedd09dfc", 1],
          [["lee2023"], "f4b52ab0-f878-4556-85a0-c7aeedd09dfc", 5],
        ]);
      }),
  );

  it.effect(
    "keeps a citation key two libraries share bound to its own library",
    () =>
      Effect.gen(function* () {
        const deps = ports({
          rpc: {
            "api.ready": {},
            "item.citationkey": {
              "1:AAAA1111": "doe2020",
              "5:BBBB2222": "doe2020",
            },
            "item.export": (params: unknown[]) =>
              JSON.stringify([
                csl("doe2020", params[2] === 1 ? "On Things" : "On Others"),
              ]),
          },
        });

        const result = yield* fetchBibliography([DOE, LEE], deps);

        expect(titles(result)).toEqual([
          ["AAAA1111", "On Things"],
          ["BBBB2222g42", "On Others"],
        ]);
      }),
  );

  it.effect(
    "reads the local API once per library, with the allowed-request header",
    () =>
      Effect.gen(function* () {
        const deps = ports({
          api: {
            "users/0": [
              { key: "AAAA1111", csljson: [csl("doe2020", "On Things")] },
            ],
            "groups/42": [
              { key: "BBBB2222", csljson: [csl("lee2023", "On Others")] },
            ],
          },
        });

        const result = yield* fetchBibliography([DOE, LEE], deps);

        expect(entries(result)).toEqual([
          ["AAAA1111", "doe2020"],
          ["BBBB2222g42", "lee2023"],
        ]);
        expect("source" in result && result.source).toBe("local-api");
        const reads = deps.calls.filter((call) => call.url !== RPC_URL);
        expect(reads.map((call) => call.url)).toEqual([
          `${ORIGIN}/api/users/0/items?itemKey=AAAA1111&include=csljson`,
          `${ORIGIN}/api/groups/42/items?itemKey=BBBB2222&include=csljson`,
        ]);
        expect(
          reads.map((call) => call.headers.get("Zotero-Allowed-Request")),
        ).toEqual(["1", "1"]);
      }),
  );

  it.effect("sends every item key of a library in one read", () =>
    Effect.gen(function* () {
      const other = { itemKey: "CCCC3333", libraryID: 1, groupID: null };
      const deps = ports({
        api: {
          "users/0": [
            { key: "AAAA1111", csljson: [csl("doe2020", "On Things")] },
            { key: "CCCC3333", csljson: [csl("roe2021", "On More")] },
          ],
        },
      });

      const result = yield* fetchBibliography([DOE, other], deps);

      expect(entries(result)).toEqual([
        ["AAAA1111", "doe2020"],
        ["CCCC3333", "roe2021"],
      ]);
      expect(deps.calls).toHaveLength(2);
      expect(deps.calls[1]!.url).toContain("itemKey=AAAA1111%2CCCCC3333");
    }),
  );

  it.effect(
    "keeps the item URI of an item Zotero holds no citation key for",
    () =>
      Effect.gen(function* () {
        const uri = "http://zotero.org/users/123/items/AAAA1111";
        const deps = ports({
          api: {
            "users/0": [{ key: "AAAA1111", csljson: [csl(uri, "On Things")] }],
          },
        });

        const bibliography = yield* fetchBibliography([DOE], deps);
        expect(entries(bibliography)).toEqual([["AAAA1111", uri]]);
      }),
  );

  it.effect("reports the disabled local API from prefs, before any read", () =>
    Effect.gen(function* () {
      const deps = ports({ localApiEnabled: false });

      const bibliography = yield* fetchBibliography([DOE], deps);
      expect(failure(bibliography)).toEqual({
        code: "local-api-disabled",
        pref: LOCAL_API_PREF,
      });
      expect(deps.calls.every((call) => call.url === RPC_URL)).toBe(true);
    }),
  );

  it.effect("reports the disabled local API when Zotero refuses the read", () =>
    Effect.gen(function* () {
      const deps = ports({ apiStatus: 403 });

      const bibliography = yield* fetchBibliography([DOE], deps);
      expect(failure(bibliography)).toEqual({
        code: "local-api-disabled",
        pref: LOCAL_API_PREF,
      });
    }),
  );

  it.effect(
    "reports the selected profile port when Zotero is unreachable",
    () =>
      Effect.gen(function* () {
        const httpPort = 45_678;
        const deps = ports({ zoteroClosed: true }, httpPort);

        const bibliography = yield* fetchBibliography([DOE], deps);
        expect(failure(bibliography)).toEqual({
          code: "zotero-unreachable",
          port: httpPort,
        });
      }),
  );

  it.effect(
    "fails before requesting an undiscoverable automatic Zotero port",
    () =>
      Effect.gen(function* () {
        const deps = ports({}, null);

        const bibliography = yield* fetchBibliography([DOE], deps);
        expect(failure(bibliography)).toEqual({
          code: "zotero-port-automatic",
          pref: "httpServer.port",
        });
        expect(deps.calls).toHaveLength(0);
      }),
  );

  it.effect("reports a local API that answers with an error status", () =>
    Effect.gen(function* () {
      const deps = ports({ apiStatus: 500 });

      const bibliography = yield* fetchBibliography([DOE], deps);
      expect(failure(bibliography)).toMatchObject({
        code: "source-failed",
        source: "local-api",
      });
    }),
  );

  it.effect(
    "fails the whole request when Better BibTeX has no citation key",
    () =>
      Effect.gen(function* () {
        const deps = ports({
          rpc: {
            "api.ready": {},
            "item.citationkey": { "1:AAAA1111": "doe2020", "5:BBBB2222": null },
            "item.export": JSON.stringify([csl("doe2020", "On Things")]),
          },
        });

        const bibliography = yield* fetchBibliography([DOE, LEE], deps);
        expect(failure(bibliography)).toEqual({
          code: "citation-key-missing",
          indexedKeys: ["BBBB2222g42"],
        });
      }),
  );

  it.effect(
    "fails the whole request when a requested item is absent from the answer",
    () =>
      Effect.gen(function* () {
        const deps = ports({
          api: {
            "users/0": [
              { key: "AAAA1111", csljson: [csl("doe2020", "On Things")] },
            ],
          },
        });

        const bibliography = yield* fetchBibliography([DOE, LEE], deps);
        expect(failure(bibliography)).toEqual({
          code: "items-missing",
          source: "local-api",
          indexedKeys: ["BBBB2222g42"],
        });
      }),
  );

  it.effect("reports a Better BibTeX export it refused", () =>
    Effect.gen(function* () {
      const deps = ports({
        rpc: {
          "api.ready": {},
          "item.citationkey": { "1:AAAA1111": "doe2020" },
        },
        rpcError: { method: "item.export", message: "not found: doe2020" },
      });

      const bibliography = yield* fetchBibliography([DOE], deps);
      expect(failure(bibliography)).toEqual({
        code: "source-failed",
        source: "better-bibtex",
        detail: "not found: doe2020",
      });
    }),
  );

  it.effect("asks nothing of Zotero when the document cites nothing", () =>
    Effect.gen(function* () {
      const deps = ports({ zoteroClosed: true });

      const bibliography = yield* fetchBibliography([], deps);
      expect(entries(bibliography)).toEqual([]);
      expect(deps.calls).toHaveLength(0);
    }),
  );
});
