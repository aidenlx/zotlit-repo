import type { ReplicaMethods, SourceOffer } from "#interface.ts";
import type { Request } from "miniflare";
import { fetch, Miniflare, Response } from "miniflare";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  expectTypeOf,
  test,
} from "vitest";

import { cloudExamples } from "@zotlit/query-views/__fixtures__/item-query/guide-commands.ts";
import { INLINE_MAX_BYTES } from "@zotlit/query-views/worker/item-query/contract.ts";
import type { WordSearch } from "@zotlit/query-views/worker/item-query/search-help.ts";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { QUERY_DATASETS } from "@zotlit/zotero-reads/contract/query-codec.ts";

import type { Packed } from "./pack.ts";
import { pack, withCommit } from "./pack.ts";
import type { CheckedBuild } from "./store.ts";
import { checkBuild, PLACEHOLDER_COMMIT } from "./store.ts";

import { guideMethods, serveCase, syncToEnd } from "#__fixtures__/library.ts";

const CALLER = `export default {
  async fetch(request, env) {
    const { object, method, args } = await request.json();
    const stub = env.REPLICA.get(env.REPLICA.idFromName(object));
    try {
      return Response.json({ value: (await stub[method](...args)) ?? null });
    } catch (error) {
      return Response.json({ error: String(error) });
    }
  },
};`;

const METHODS = Object.keys({
  sync: true,
  status: true,
  query: true,
  values: true,
  schema: true,
  guide: true,
  erase: true,
  source: true,
  cancel: true,
} satisfies Record<keyof ReplicaMethods, true>);

const MEMBERS = `import { Replica } from "./worker.mjs";
const methods = new Set(${JSON.stringify(METHODS)});
export default {
  async fetch(request, env) {
    const stub = env.REPLICA.get(env.REPLICA.idFromName("members"));
    const names = new Set(["ctx", "env"]);
    for (let proto = Replica.prototype; proto !== Object.prototype; proto = Object.getPrototypeOf(proto))
      for (const name of Object.getOwnPropertyNames(proto))
        if (name !== "constructor") names.add(name);
    const answers = {};
    for (const name of [...names].filter((name) => !methods.has(name)).toSorted())
      answers[name] = await (async () => stub[name]({ type: "answer", waiters: [] }))().then(
        (value) => ({ value: value ?? null }),
        (error) => ({ error: String(error) }),
      );
    return Response.json(answers);
  },
};`;

const work = mkdtempSync(join(tmpdir(), "cloud-replica-pack-"));
let packed: Packed;
let build: CheckedBuild;

beforeAll(async () => {
  packed = await pack(join(work, "first"));
  build = checkBuild(readFileSync(packed.file), packed.digest);
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

const HEAD = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();

const NOT_COMMITS = [
  [
    "code in the place of the commit",
    `${HEAD}", "commit": (globalThis.injected = "ran"), "x": "`,
  ],
  ["an upper-case commit", "0123456789ABCDEF0123456789ABCDEF01234567"],
  ["39 characters", HEAD.slice(0, 39)],
  ["41 characters", `${HEAD}0`],
  ["a space inside", `${HEAD.slice(0, 20)} ${HEAD.slice(21)}`],
  ["a line end inside", `${HEAD.slice(0, 20)}\n${HEAD.slice(21)}`],
  ["an empty text", ""],
] as const;

const script = (text: string) =>
  new Map([["worker.mjs", new TextEncoder().encode(text)]]);
const field = `var BUILD = {\n\t"commit": "${PLACEHOLDER_COMMIT}"\n};\n`;

describe("the packed Cloud Replica Worker", () => {
  test("two packs of one tree give the same tarball", async () => {
    const second = await pack(join(work, "second"));
    expect(second.digest).toBe(packed.digest);
    expect(readFileSync(second.file)).toEqual(readFileSync(packed.file));
  });

  test("differs from the build with the placeholder commit only in the commit", async () => {
    const placeholder = await pack(
      join(work, "placeholder"),
      PLACEHOLDER_COMMIT,
    );
    expect(placeholder.digest).toBe(packed.digest);
    const { files } = checkBuild(
      readFileSync(placeholder.file),
      placeholder.digest,
    );
    const names = [...build.files.keys()];
    expect([...files.keys()]).toEqual(names);
    const read = (from: ReadonlyMap<string, Uint8Array>, name: string) =>
      Buffer.from(from.get(name)!).toString("latin1");
    expect(
      names.filter((name) => read(build.files, name) !== read(files, name)),
    ).toEqual(["REVISION", "SHA256SUMS", "worker.mjs"]);
    for (const name of ["REVISION", "worker.mjs"]) {
      expect(read(build.files, name).split(HEAD)).toHaveLength(2);
      expect(read(build.files, name).replace(HEAD, PLACEHOLDER_COMMIT)).toBe(
        read(files, name),
      );
    }
    const otherSums = (from: ReadonlyMap<string, Uint8Array>) =>
      read(from, "SHA256SUMS")
        .split("\n")
        .filter((line) => !/ {2}(?:REVISION|worker\.mjs)$/u.test(line));
    expect(otherSums(build.files)).toEqual(otherSums(files));
  });

  test("names the commit, search mode, main module and Durable Object class", () => {
    expect(build.revision).toBe(HEAD);
    expectTypeOf(build.manifest.wordSearch).toEqualTypeOf<WordSearch>();
    expect(
      JSON.parse(new TextDecoder().decode(build.files.get("manifest.json"))),
    ).toMatchObject({ wordSearch: "none" });
    expect(build.manifest.mainModule).toBe("worker.mjs");
    expect(build.manifest.durableObject).toEqual({
      exportName: "Replica",
      storage: "sqlite",
    });
  });

  test.each(NOT_COMMITS)("pack refuses %s as the commit", (_, commit) => {
    expect(() => withCommit(script(field), "worker.mjs", commit)).toThrow(
      /is not a commit/,
    );
  });

  test("puts the commit only in the place of BUILD.commit", () => {
    expect(
      String(withCommit(script(field), "worker.mjs", HEAD).get("worker.mjs")),
    ).toBe(field.replace(PLACEHOLDER_COMMIT, HEAD));
    expect(() =>
      withCommit(
        script(`var other = "${PLACEHOLDER_COMMIT}";\n`),
        "worker.mjs",
        HEAD,
      ),
    ).toThrow(/BUILD\.commit/);
  });

  async function library(
    server: Awaited<ReturnType<typeof startWorkloadServer>>,
  ) {
    const served = await serveCase(server, "small@2#1/scattered-edits");
    const workers = await startPacked(CALLER, served.baseUrl);
    const worker = {
      async call<T = unknown>(
        object: string,
        method: string,
        ...args: unknown[]
      ) {
        const response = await workers.miniflare.dispatchFetch(
          "http://caller/",
          {
            method: "POST",
            body: JSON.stringify({ object, method, args }),
          },
        );
        const answer = (await response.json()) as { value?: T; error?: string };
        if (answer.error !== undefined) throw new Error(answer.error);
        return answer.value as T;
      },
    };

    return {
      worker,
      served,
      [Symbol.asyncDispose]: () => workers[Symbol.asyncDispose](),
    };
  }

  test("runs in workerd from the tarball: source, status, a sync and a query", async () => {
    await using server = await startWorkloadServer();
    await using packed = await library(server);
    const { worker, served } = packed;
    expect(await worker.call<SourceOffer>("library", "source")).toEqual({
      repository: "https://github.com/aidenlx/zotlit-repo",
      commit: HEAD,
    });
    expect(await worker.call("library", "status")).toEqual({
      state: "never-synced",
    });
    const status = await syncToEnd(worker, "library", served);
    expect(status.state).toBe("ready");
    const answer = JSON.parse(
      await worker.call<string>("library", "query", {
        limit: "all",
        fields: '["key"]',
      }),
    ) as { rows: unknown[] };
    expect(answer.rows.length).toBeGreaterThan(0);
  });

  test("each cloud command and expression fits inline on every dataset it advertises", async () => {
    await using server = await startWorkloadServer();
    await using packed = await library(server);
    const { worker, served } = packed;
    await syncToEnd(worker, "library", served);
    const full = await worker.call<string>("library", "guide", {});
    expect
      .soft(full)
      .not.toMatch(
        /\bvault\b|annotation-image|this[.-](?:item|attachment)|plugin log|library scope|on this machine|local Zotero/iu,
      );
    expect.soft(full).not.toContain("using the same library selection");
    expect.soft(full).toContain("once per selected Library");
    const authors = new Set<string>();
    const tags = new Set<string>();
    for (const { command, args, line } of cloudExamples(full)) {
      const method = guideMethods.get(command);
      if (!method) throw new Error(line);
      if (method === "guide") {
        const section = await worker.call<string>("library", method, args);
        if (!full.includes(section)) throw new Error(line);
        continue;
      }
      const datasets =
        method === "values" || args.from ? [args.from] : QUERY_DATASETS;
      for (const from of datasets) {
        const text = await worker.call<string>(
          "library",
          method,
          from ? { ...args, from } : args,
        );
        expect
          .soft(Buffer.byteLength(text), line)
          .toBeLessThanOrEqual(INLINE_MAX_BYTES);
        const answer = JSON.parse(text) as {
          ok: boolean;
          warnings?: unknown[];
          returnedCount?: number;
        };
        expect.soft(answer.ok, `${line} ${from}`).toBe(true);
        expect.soft(answer.warnings ?? [], `${line} ${from}`).toEqual([]);
        if (from && args.group?.startsWith("tags[")) tags.add(from);
        if (from && args.group?.endsWith("creators[].fullName")) {
          if ((answer.returnedCount ?? 0) === 0) throw new Error(line);
          authors.add(from);
        }
      }
    }
    expect(authors).toEqual(new Set(QUERY_DATASETS));
    expect(tags).toEqual(new Set(QUERY_DATASETS));
  }, 60000);

  test("answers over RPC only the eight methods of its interface", async () => {
    await using workers = await startPacked(MEMBERS);
    const response = await workers.miniflare.dispatchFetch("http://caller/");
    const answers = (await response.json()) as Record<
      string,
      { readonly error?: string; readonly value?: unknown }
    >;
    expect(
      Object.fromEntries(
        Object.entries(answers).map(([name, answer]) => [
          name,
          /is a reserved method|does not implement the method/u.exec(
            answer.error ?? "",
          )?.[0] ?? answer,
        ]),
      ),
    ).toStrictEqual({
      alarm: "is a reserved method",
      ctx: "does not implement the method",
      env: "does not implement the method",
    });
  });
});

async function startPacked(caller: string, api?: string) {
  const { manifest, files } = build;
  const modules = Object.fromEntries(
    manifest.modules.map(({ name, type }) => [
      name,
      { type, contents: new Uint8Array(files.get(name)!) },
    ]),
  );
  const compatibility = {
    compatibilityDate: manifest.compatibilityDate,
    compatibilityFlags: [...manifest.compatibilityFlags],
  };
  const miniflare = new Miniflare({
    workers: [
      {
        config: {
          name: "caller",
          manifest: {
            mainModule: "caller.mjs",
            modules: {
              "caller.mjs": { type: "esm", contents: caller },
              ...modules,
            },
          },
          ...compatibility,
          env: {
            REPLICA: {
              type: "durable-object",
              worker: "replica",
              exportName: manifest.durableObject.exportName,
            },
          },
        },
      },
      {
        config: {
          name: "replica",
          manifest: { mainModule: manifest.mainModule, modules },
          ...compatibility,
          env:
            api === undefined
              ? {}
              : { ZOTERO_API_BASE_URL: { type: "text", value: api } },
          exports: {
            [manifest.durableObject.exportName]: {
              type: "durable-object",
              storage: manifest.durableObject.storage,
            },
          },
        },
        dev: {
          outboundService: {
            type: "fetcher",
            handler: (request: Request) =>
              api !== undefined &&
              new URL(request.url).origin === new URL(api).origin
                ? fetch(request.url, {
                    method: request.method,
                    headers: request.headers,
                  })
                : new Response(`The test may not fetch ${request.url}`, {
                    status: 599,
                  }),
          },
        },
      },
    ],
    resourcePersistencePath: mkdtempSync(join(work, "persist-")),
  });
  await miniflare.ready;
  return { miniflare, [Symbol.asyncDispose]: () => miniflare.dispose() };
}
