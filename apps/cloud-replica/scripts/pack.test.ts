import type { SourceOffer } from "#interface.ts";
import type { Request } from "miniflare";
import { fetch, Miniflare, Response } from "miniflare";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import type { Packed } from "./pack.ts";
import { pack, PLACEHOLDER_COMMIT } from "./pack.ts";
import type { CheckedBuild } from "./store.ts";
import { checkBuild } from "./store.ts";

import { serveCase, syncToEnd } from "#__fixtures__/library.ts";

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

const work = mkdtempSync(join(tmpdir(), "cloud-replica-pack-"));
let packed: Packed;
let build: CheckedBuild;

beforeAll(async () => {
  packed = await pack(join(work, "first"));
  const folder = join(work, "build");
  mkdirSync(folder);
  execFileSync("tar", ["-xzf", packed.file, "-C", folder]);
  build = checkBuild(folder, packed.digest);
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

const HEAD = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();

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
    const folder = join(work, "placeholder-build");
    mkdirSync(folder);
    execFileSync("tar", ["-xzf", placeholder.file, "-C", folder]);
    const names = readdirSync(build.folder).toSorted();
    expect(readdirSync(folder).toSorted()).toEqual(names);
    const read = (from: string, name: string) =>
      readFileSync(join(from, name), "latin1");
    expect(
      names.filter((name) => read(build.folder, name) !== read(folder, name)),
    ).toEqual(["REVISION", "SHA256SUMS", "worker.mjs"]);
    for (const name of ["REVISION", "worker.mjs"]) {
      expect(read(build.folder, name).split(HEAD)).toHaveLength(2);
      expect(read(build.folder, name).replace(HEAD, PLACEHOLDER_COMMIT)).toBe(
        read(folder, name),
      );
    }
    const otherSums = (from: string) =>
      read(from, "SHA256SUMS")
        .split("\n")
        .filter((line) => !/ {2}(?:REVISION|worker\.mjs)$/u.test(line));
    expect(otherSums(build.folder)).toEqual(otherSums(folder));
  });

  test("names the commit, the main module and the Durable Object class", () => {
    expect(build.revision).toBe(HEAD);
    expect(build.manifest.mainModule).toBe("worker.mjs");
    expect(build.manifest.durableObject).toEqual({
      exportName: "Replica",
      storage: "sqlite",
    });
  });

  test("the check of the consumer refuses a changed byte, another file and another digest", () => {
    const changed = join(work, "changed");
    cpSync(build.folder, changed, { recursive: true });
    appendFileSync(join(changed, "worker.mjs"), "\n");
    expect(() => checkBuild(changed, packed.digest)).toThrow(
      /SHA-256 of worker\.mjs/,
    );

    const added = join(work, "added");
    cpSync(build.folder, added, { recursive: true });
    writeFileSync(join(added, "extra.mjs"), "export {};\n");
    expect(() => checkBuild(added, packed.digest)).toThrow(/extra\.mjs/);

    expect(() => checkBuild(build.folder, "0".repeat(64))).toThrow(
      /build digest/,
    );
  });

  test("the check of the consumer refuses a symbolic link and a hard link", () => {
    const symbolic = join(work, "symbolic");
    cpSync(build.folder, symbolic, { recursive: true });
    rmSync(join(symbolic, "LICENSE"));
    symlinkSync(join(build.folder, "LICENSE"), join(symbolic, "LICENSE"));
    expect(() => checkBuild(symbolic, packed.digest)).toThrow(
      /LICENSE, which is not a plain file/,
    );

    const hard = join(work, "hard");
    cpSync(build.folder, hard, { recursive: true });
    linkSync(join(hard, "LICENSE"), join(work, "LICENSE"));
    expect(() => checkBuild(hard, packed.digest)).toThrow(
      /LICENSE, which is not a plain file/,
    );
  });

  test("runs in workerd from the tarball: source, status, a sync and a query", async () => {
    await using server = await startWorkloadServer();
    const served = await serveCase(server, "small@2#1/scattered-edits");
    const { manifest, folder } = build;
    const miniflare = new Miniflare({
      workers: [
        {
          config: {
            name: "caller",
            manifest: {
              mainModule: "caller.mjs",
              modules: { "caller.mjs": { type: "esm", contents: CALLER } },
            },
            compatibilityDate: manifest.compatibilityDate,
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
            manifest: {
              mainModule: manifest.mainModule,
              modules: Object.fromEntries(
                manifest.modules.map(({ name, type }) => [
                  name,
                  {
                    type,
                    contents: new Uint8Array(readFileSync(join(folder, name))),
                  },
                ]),
              ),
            },
            compatibilityDate: manifest.compatibilityDate,
            compatibilityFlags: [...manifest.compatibilityFlags],
            env: {
              ZOTERO_API_BASE_URL: { type: "text", value: served.baseUrl },
            },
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
                new URL(request.url).origin === new URL(served.baseUrl).origin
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
      resourcePersistencePath: join(work, "persist"),
    });
    await using _miniflare = {
      [Symbol.asyncDispose]: () => miniflare.dispose(),
    };
    await miniflare.ready;
    const worker = {
      async call<T = unknown>(
        object: string,
        method: string,
        ...args: unknown[]
      ) {
        const response = await miniflare.dispatchFetch("http://caller/", {
          method: "POST",
          body: JSON.stringify({ object, method, args }),
        });
        const answer = (await response.json()) as { value?: T; error?: string };
        if (answer.error !== undefined) throw new Error(answer.error);
        return answer.value as T;
      },
    };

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
});
