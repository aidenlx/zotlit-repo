import { readFile } from "node:fs/promises";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { basename, join } from "node:path";

import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import {
  changeSeededItems,
  seedLibrary,
  seedItemKey,
} from "@zotlit/web-library/fake-zotero-api/seed";

import {
  BENCH_KEY,
  BENCH_USER_ID,
} from "../../bench/replica-benchmark/account.ts";

const ACCOUNT = { userID: BENCH_USER_ID, username: "fixture-reader" } as const;
const READ_ALL = {
  user: { library: true, notes: true, files: true, write: false },
  groups: { all: { library: true, write: false } },
} as const;

export interface ManifestCase {
  readonly name: string;
  readonly steps: readonly (
    | {
        readonly kind: "reset";
        readonly description?: string;
        readonly items: number;
        readonly citekeys?: number;
      }
    | {
        readonly kind: "advance";
        readonly description?: string;
        readonly change: { readonly items: number; readonly round: number };
      }
    | {
        readonly kind: "sync";
        readonly label: string;
        readonly reads: boolean;
        readonly search?: string | null;
        readonly outside?: boolean;
      }
    | {
        readonly kind: Exclude<string, "reset" | "advance" | "sync">;
        readonly [field: string]: unknown;
      }
  )[];
}

export function desktopCases({
  items = 50_000,
  changed = 5_000,
  daily = 100,
} = {}): ManifestCase[] {
  return [
    {
      name: "desktop-measure",
      steps: [
        { kind: "reset", items, description: `seed ${items} items` },
        { kind: "sync", label: "first-build", reads: false, outside: true },
        {
          kind: "advance",
          change: { items: changed, round: 1 },
          description: `change ${changed} items`,
        },
        { kind: "sync", label: "changed", reads: false },
        {
          kind: "advance",
          change: { items: daily, round: 2 },
          description: `change ${daily} items`,
        },
        {
          kind: "sync",
          label: "daily",
          reads: true,
          search: "Seeded study 1 of reading habits, revision 2",
        },
      ],
    },
  ];
}

export function perceivedCases({
  items = 50_000,
  interactOps = null as readonly string[] | null,
} = {}): ManifestCase[] {
  const advance = (count: number, round: number) => ({
    kind: "advance" as const,
    change: { items: count, round },
    description: `change ${count} items`,
  });
  return [
    {
      name: `perceived-${items}`,
      steps: [
        {
          kind: "reset",
          items,
          citekeys: 10,
          description: `seed ${items} items`,
        },
        { kind: "first-answers", label: "key entered" },
        { kind: "storage", label: "after first build" },
        { kind: "interact", label: "idle", durationMs: 8_000 },
        { kind: "restart", label: "stored library" },
        { kind: "unchanged-sync", label: "nothing changed" },
        advance(1, 1),
        { kind: "freshness", label: "1 change", round: 1 },
        advance(100, 2),
        { kind: "freshness", label: "100 changes", round: 2 },
        advance(5_000, 3),
        { kind: "freshness", label: "5000 changes", round: 3 },
        advance(5_000, 4),
        { kind: "stop", label: "5000 changes" },
        { kind: "storage", label: "end" },
        advance(5_000, 5),
        {
          kind: "interact",
          label: interactOps
            ? `5000 changes, ${interactOps.join("+")} only`
            : "5000 changes",
          sync: true,
          round: 5,
          ...(interactOps && { ops: interactOps }),
        },
        { kind: "remove", label: "remove data" },
      ],
    },
  ];
}

export function commonCases(
  items: number,
  includeSingleChanges = false,
  ops?: readonly string[],
): ManifestCase[] {
  const changes = [0, 1, 100];
  const batches = includeSingleChanges
    ? [changes, ...changes.map((change) => [change])]
    : [changes];
  return batches.map((batch) => {
    const steps: ManifestCase["steps"][number][] = [
      { kind: "reset", items, citekeys: 10 },
      { kind: "first-answers", label: "warm library" },
    ];
    for (const count of batch) {
      if (count === 0) {
        steps.push({
          kind: "interact",
          label: "unchanged",
          sync: true,
          ...(ops && { ops }),
        });
      } else {
        const round = changes.indexOf(count);
        steps.push(
          { kind: "advance", change: { items: count, round } },
          {
            kind: "interact",
            label: `${count} changes`,
            sync: true,
            round,
            ...(ops && { ops }),
          },
        );
      }
    }
    steps.push({ kind: "remove", label: "remove data" });
    return {
      name:
        batch.length === 1 ? `common-${items}-${batch[0]}` : `common-${items}`,
      steps,
    };
  });
}

export interface BenchServer {
  readonly controlUrl: string;
  readonly apiUrl: string;
  readonly requests: () => number;
  readonly bytes: () => number;
  close(): Promise<void>;
}

const cors = (out: ServerResponse) => {
  out.setHeader("Access-Control-Allow-Origin", "*");
  out.setHeader(
    "Access-Control-Allow-Methods",
    "HEAD, GET, POST, PUT, PATCH, DELETE",
  );
  out.setHeader(
    "Access-Control-Allow-Headers",
    "Authorization, Content-Type, If-Match, If-None-Match, If-Modified-Since-Version, If-Unmodified-Since-Version, Zotero-API-Key, Zotero-API-Version, Zotero-Schema-Version, Zotero-Write-Token",
  );
  out.setHeader(
    "Access-Control-Expose-Headers",
    "Backoff, ETag, Last-Modified-Version, Link, Retry-After, Total-Results, Zotero-API-Version, Zotero-Full-Text-Reindexing, Zotero-TTS-Standard-Credits-Remaining, Zotero-TTS-Premium-Credits-Remaining, Zotero-TTS-Dev",
  );
  out.setHeader("Access-Control-Max-Age", "86400");
};

export async function startBenchServer({
  host,
  port,
  pluginDir,
  cases = desktopCases(),
  workload,
}: {
  host: string;
  port: number;
  pluginDir: string;
  cases?: readonly ManifestCase[];
  workload?: {
    readonly url: string;
    step(name: string, kind: "reset" | "advance"): Promise<unknown>;
    stats(): Promise<unknown>;
  };
}): Promise<BenchServer> {
  const apiUrl = workload?.url ?? `http://${host}:${port + 1}`;
  let api: FakeZoteroApi | null = null;
  let requests = 0;
  let bytes = 0;
  let seeded = 0;
  const reset = (items: number, citekeys = 0) => {
    seeded = items;
    api = new FakeZoteroApi(ACCOUNT);
    seedLibrary(api.user, { items });
    for (let index = 0; index < Math.min(citekeys, items); index++)
      api.user.updateItem(seedItemKey(index), {
        citationKey: `seed${index + 1}`,
      });
    api.addKey(BENCH_KEY, READ_ALL);
    api.baseUrl = apiUrl;
  };
  const relay = async (incoming: IncomingMessage, out: ServerResponse) => {
    cors(out);
    if (incoming.method === "OPTIONS") return void out.writeHead(204).end();
    if (!api) return void out.writeHead(503).end("Reset the fake API first");
    requests++;
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers))
      if (typeof value === "string") headers.set(name, value);
      else if (Array.isArray(value)) headers.set(name, value.join(", "));
    const response = await api.handle(
      new Request(new URL(incoming.url ?? "/", apiUrl), {
        method: incoming.method ?? "GET",
        headers,
      }),
    );
    const body = Buffer.from(await response.arrayBuffer());
    bytes += body.byteLength;
    out
      .writeHead(response.status, Object.fromEntries(response.headers))
      .end(body);
  };
  const control = async (incoming: IncomingMessage, out: ServerResponse) => {
    cors(out);
    if (incoming.method === "OPTIONS") return void out.writeHead(204).end();
    const url = new URL(incoming.url ?? "/", "http://control");
    const json = (value: unknown) =>
      void out
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(value));
    const number = (name: string) => Number(url.searchParams.get(name));
    if (url.pathname === "/ctl/reset") {
      reset(number("items"));
      return json({ apiUrl });
    }
    if (url.pathname === "/ctl/change") {
      if (!api) return void out.writeHead(409).end("Reset the fake API first");
      changeSeededItems(api.user, {
        items: number("items"),
        round: number("round"),
      });
      return json({ ok: true });
    }
    if (url.pathname === "/ctl/manifest")
      return json({
        cases: cases.map((c) => ({
          name: c.name,
          steps: c.steps,
        })),
      });
    if (url.pathname === "/ctl/step") {
      const found = cases.find((c) => c.name === url.searchParams.get("case"));
      const step = found?.steps[number("index")];
      if (
        workload &&
        found &&
        (step?.kind === "reset" || step?.kind === "advance")
      ) {
        return json(await workload.step(found.name, step.kind));
      }
      if (step?.kind === "reset") {
        const seed = step as { items: number; citekeys?: number };
        reset(seed.items, seed.citekeys);
        return json({ apiUrl });
      }
      if (step?.kind !== "advance")
        return void out.writeHead(400).end("No reset or advance step there");
      if (!api) return void out.writeHead(409).end("Reset the fake API first");
      const { change } = step as { change: { items: number; round: number } };
      changeSeededItems(api.user, {
        items: Math.min(change.items, seeded),
        round: change.round,
      });
      return json({ ok: true });
    }
    if (url.pathname === "/ctl/stats")
      return json(workload ? await workload.stats() : { requests, bytes });
    if (
      url.pathname.startsWith("/plugin/") ||
      url.pathname.startsWith("/worker/")
    ) {
      const data = await readFile(
        join(pluginDir, basename(url.pathname)),
      ).catch(() => null);
      return void (data
        ? out.writeHead(200).end(data)
        : out.writeHead(404).end());
    }
    out.writeHead(404).end();
  };
  const fail = (out: ServerResponse) => (error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.stack : String(error)}\n`,
    );
    if (!out.headersSent) out.writeHead(500);
    out.end(String(error));
  };
  const listen = (handler: typeof relay, at: number) =>
    new Promise<Server>((resolve, reject) => {
      const server = createServer((i, o) => void handler(i, o).catch(fail(o)));
      server.once("error", reject);
      server.listen(at, host, () => resolve(server));
    });
  const servers = [await listen(control, port)];
  if (!workload) servers.push(await listen(relay, port + 1));
  return {
    controlUrl: `http://${host}:${port}`,
    apiUrl,
    requests: () => requests,
    bytes: () => bytes,
    close: () =>
      Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => {
              server.closeAllConnections();
              server.close(() => resolve());
            }),
        ),
      ).then(() => undefined),
  };
}
