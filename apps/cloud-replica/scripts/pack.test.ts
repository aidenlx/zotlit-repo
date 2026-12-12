import type { ReplicaMethods, SourceOffer } from "#interface.ts";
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
import { pack, withCommit } from "./pack.ts";
import type { CheckedBuild } from "./store.ts";
import { checkBuild, PLACEHOLDER_COMMIT, sha256 } from "./store.ts";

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

const METHODS = Object.keys({
  sync: true,
  status: true,
  query: true,
  values: true,
  schema: true,
  guide: true,
  erase: true,
  source: true,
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
  const folder = join(work, "build");
  mkdirSync(folder);
  execFileSync("tar", ["-xzf", packed.file, "-C", folder]);
  build = checkBuild(folder, packed.digest);
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

const HEAD = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();

const OTHER_COMMIT = "0123456789abcdef0123456789abcdef01234567";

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

function copied(change: (folder: string) => void): string {
  const folder = mkdtempSync(join(work, "changed-"));
  cpSync(build.folder, folder, { recursive: true });
  change(folder);
  return folder;
}

const resummed = (change: (folder: string) => void) =>
  copied((folder) => {
    change(folder);
    writeFileSync(
      join(folder, "SHA256SUMS"),
      readdirSync(folder)
        .filter((file) => file !== "SHA256SUMS")
        .toSorted()
        .map((file) => `${sha256(readFileSync(join(folder, file)))}  ${file}\n`)
        .join(""),
    );
  });

const rewrite =
  (name: string, change: (text: string) => string) => (folder: string) =>
    writeFileSync(
      join(folder, name),
      change(readFileSync(join(folder, name), "utf8")),
    );

const withRevision = (commit: string, revision: string) =>
  resummed((folder) => {
    const main = join(folder, "worker.mjs");
    writeFileSync(
      main,
      readFileSync(main, "latin1").replace(HEAD, () => commit),
      "latin1",
    );
    writeFileSync(join(folder, "REVISION"), revision);
  });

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

  test.each([
    [
      "another worker.mjs",
      "worker.mjs",
      (bytes: Buffer) =>
        Buffer.from(
          bytes
            .toString("utf8")
            .replace("export {", "globalThis.other = 1;\nexport {"),
        ),
    ],
    [
      "one changed byte",
      "sqlite-engine.wasm",
      (bytes: Buffer) =>
        Buffer.from(bytes.map((byte, at) => (at === 0 ? byte ^ 1 : byte))),
    ],
  ])(
    "the check of the consumer refuses %s with rewritten sums and the asked digest",
    (_, name, change) => {
      const folder = resummed((copy) => {
        const changed = change(readFileSync(join(copy, name)));
        expect(changed).not.toEqual(readFileSync(join(copy, name)));
        writeFileSync(join(copy, name), changed);
      });
      expect(() => checkBuild(folder, packed.digest)).toThrow(
        /content of the build gives the build digest/,
      );
    },
  );

  test.each([
    [
      "SHA256SUMS with a line twice",
      () =>
        copied(
          rewrite(
            "SHA256SUMS",
            (text) => `${text.slice(0, text.indexOf("\n") + 1)}${text}`,
          ),
        ),
      /SHA256SUMS is not in the form/,
    ],
    [
      "SHA256SUMS with text after a name",
      () =>
        copied(
          rewrite("SHA256SUMS", (text) =>
            text.replace("  LICENSE\n", "  LICENSE  other\n"),
          ),
        ),
      /SHA256SUMS is not in the form/,
    ],
    [
      "a BUILD_DIGEST with spaces around the digest",
      () => resummed(rewrite("BUILD_DIGEST", (text) => ` ${text.trim()} \n`)),
      /build digest/,
    ],
  ])("the check of the consumer refuses %s", (_, changed, message) => {
    expect(() => checkBuild(changed(), packed.digest)).toThrow(message);
  });

  test.each(NOT_COMMITS)(
    "the check of the consumer refuses %s as the commit in REVISION and worker.mjs, with rewritten sums and the asked digest",
    (_, commit) => {
      const folder = withRevision(commit, commit === "" ? "" : `${commit}\n`);
      expect(() => checkBuild(folder, packed.digest)).toThrow(
        /REVISION holds .*, which is not a commit/,
      );
    },
  );

  test("the check of the consumer takes another commit, with no line end: only the attestation shows the commit", () => {
    const folder = withRevision(OTHER_COMMIT, OTHER_COMMIT);
    expect(checkBuild(folder, packed.digest).revision).toBe(OTHER_COMMIT);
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

  test("runs in workerd from the tarball: source, status, a sync and a query", async () => {
    await using server = await startWorkloadServer();
    const served = await serveCase(server, "small@2#1/scattered-edits");
    await using workers = await startPacked(CALLER, served.baseUrl);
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
  const { manifest, folder } = build;
  const modules = Object.fromEntries(
    manifest.modules.map(({ name, type }) => [
      name,
      { type, contents: new Uint8Array(readFileSync(join(folder, name))) },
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
