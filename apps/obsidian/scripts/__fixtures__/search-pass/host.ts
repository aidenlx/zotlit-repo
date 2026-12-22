import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";

import { effectEntry, effectEntryCheck } from "@zotlit/plugin-kernel/vite";
import { RUNTIMES } from "@zotlit/scripts/runtime-table";
import { FLOOR_PIECE_URL_GLOBAL } from "@zotlit/zotero-reads/contract/web-worker.ts";

import {
  builtModule,
  exported,
  floorOf,
  floorWasm,
  floorWorker,
  ROOTS,
} from "../floor-worker.ts";
import { FLOOR_FILL } from "../../web-worker.ts";
import type { PassAnswers, PassJob, PassQuery, PassResult } from "./pass.ts";

const HERE = import.meta.dirname;
const WORKER_SOURCE = fileURLToPath(
  new URL(".", import.meta.resolve("@zotlit/zotero-reads/worker/serve.ts")),
);

export type PassFiles = Record<string, string | Uint8Array<ArrayBuffer>>;

export async function passFiles(measure = false): Promise<PassFiles> {
  const [root, floorRoot] = ROOTS;
  const worker = exported(
    await builtModule({
      id: "virtual:search-pass",
      entry: measure ? join(HERE, "../../phone-search/pass-worker.ts") : join(HERE, "worker-test-entry.ts"),
      runtime: RUNTIMES.webWorker,
      form: "string",
      fill: FLOOR_FILL,
      config: {
        ...root!.config,
        plugins: [
          effectEntry("worker", {
            scopes: [HERE, WORKER_SOURCE, join(HERE, "../../phone-search")],
          }),
          effectEntryCheck("worker"),
        ],
      },
    }),
  );
  const floor = inflateRawSync(
    Buffer.from(exported(await builtModule(floorRoot!)), "base64"),
  ).toString("utf8");
  return {
    "page.html": "<!doctype html><title>search pass</title>",
    "worker.js": worker,
    "floor.js": floor,
    "engine.wasm": await floorWasm(),
  };
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "*",
};

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html",
  js: "text/javascript",
  json: "application/json",
};

export interface PassApi {
  readonly handle: (request: Request) => Promise<Response>;
}

export interface PassServer {
  readonly base: string;
  readonly marks: readonly { readonly phase: string; readonly at: number }[];
  readonly result: () => PassResult | null;
  readonly clearMarks: () => void;
  readonly close: () => Promise<void>;
}

export async function servePass({
  host,
  port = 0,
  api,
  files,
  mutate,
  now,
}: {
  readonly host: string;
  readonly port?: number;
  readonly api: PassApi;
  readonly files: PassFiles;
  readonly mutate: (count: number) => void;
  readonly now?: () => number;
}): Promise<PassServer> {
  const marks: { phase: string; at: number }[] = [];
  let posted: PassResult | null = null;
  const body = (request: IncomingMessage) =>
    new Promise<string>((resolve) => {
      const chunks: Buffer[] = [];
      request
        .on("data", (chunk: Buffer) => chunks.push(chunk))
        .on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    });
  const handler = async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url!, `http://${host}`);
    if (url.pathname.startsWith("/_/")) {
      if (request.method === "OPTIONS")
        return void response.writeHead(204, CORS).end();
      const name = url.pathname.slice(3);
      if (name === "mutate") {
        mutate(Number(url.searchParams.get("count") ?? "0"));
        return void response.writeHead(204, CORS).end();
      }
      if (name === "mark") {
        marks.push({
          phase: url.searchParams.get("phase") ?? "",
          at: now?.() ?? marks.length,
        });
        return void response.writeHead(204, CORS).end();
      }
      if (name === "result") {
        posted = JSON.parse(await body(request)) as PassResult;
        return void response.writeHead(204, CORS).end();
      }
      const file = files[name];
      if (file === undefined) return void response.writeHead(404, CORS).end();
      response.writeHead(200, {
        ...CORS,
        "content-type":
          CONTENT_TYPES[name.split(".").at(-1)!] ?? "application/octet-stream",
      });
      return void response.end(file);
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers))
      if (typeof value === "string") headers.set(name, value);
    const answer = await api.handle(
      new Request(url, { method: request.method, headers }),
    );
    const out: Record<string, string> = {};
    answer.headers.forEach((value, name) => {
      out[name] = value;
    });
    response
      .writeHead(answer.status, out)
      .end(Buffer.from(await answer.arrayBuffer()));
  };
  const server = createServer((request, response) => {
    handler(request, response).catch((error: unknown) => {
      response.writeHead(500, CORS).end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  const { port: bound } = server.address() as AddressInfo;
  return {
    base: `http://${host}:${bound}/`,
    marks,
    result: () => posted,
    clearMarks: () => {
      marks.length = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export type PageJob = Omit<PassJob, "base" | "wasm" | "queries">;

export const pageExpression = (base: string, job: PageJob): string => `(async () => {
  const base = ${JSON.stringify(base)};
  const [text, floor, wasm, queries] = await Promise.all([
    fetch(base + "_/worker.js").then((r) => r.text()),
    fetch(base + "_/floor.js").then((r) => r.text()),
    fetch(base + "_/engine.wasm").then((r) => r.arrayBuffer()),
    fetch(base + "_/queries.json").then((r) => r.json()),
  ]);
  try {
    new Function(text);
  } catch (error) {
    return { error: "The Worker text does not load: " + error.name + ": " + error.message };
  }
  const floorUrl = URL.createObjectURL(new Blob([floor], { type: "text/javascript" }));
  const url = URL.createObjectURL(new Blob([${JSON.stringify(`self[${JSON.stringify(FLOOR_PIECE_URL_GLOBAL)}] = `)} + JSON.stringify(floorUrl) + ";\\n", text], { type: "text/javascript" }));
  const worker = new Worker(url);
  const job = { ...${JSON.stringify(job)}, base, wasm: new Uint8Array(wasm), queries };
  const answer = await new Promise((resolve) => {
    worker.onmessage = (e) => e.data.listening ? worker.postMessage(job, [wasm]) : resolve(e.data);
    worker.onerror = (e) => resolve({ error: "The Worker failed: " + (e.message || "no message") + " at " + (e.filename || "?") + ":" + e.lineno + ":" + e.colno });
  });
  worker.terminate();
  if (!answer.result) return answer;
  await fetch(base + "_/result", { method: "POST", body: JSON.stringify(answer.result) });
  return answer.result.summary;
})()`;

interface PassWorker {
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  postMessage(message: unknown): void;
  terminate(): void;
}

export async function passInNode(
  server: PassServer,
  files: PassFiles,
  job: PageJob & { readonly queries: readonly PassQuery[] },
): Promise<PassResult> {
  const floor = floorOf();
  const floorUrl = URL.createObjectURL(new Blob([files["floor.js"]!]));
  const url = URL.createObjectURL(
    new Blob([
      `self[${JSON.stringify(FLOOR_PIECE_URL_GLOBAL)}] = ${JSON.stringify(floorUrl)};\n`,
      files["worker.js"]!,
    ]),
  );
  const worker = floorWorker(url, floor, {
    handle: (request) => fetch(request),
  }) as PassWorker;
  const wasm = await floorWasm();
  try {
    const answer = await new Promise<{ result?: PassResult; error?: string }>(
      (resolve) => {
        worker.addEventListener("message", (event: MessageEvent) => {
          if ((event.data as { listening?: true }).listening)
            worker.postMessage({ ...job, base: server.base, wasm });
          else resolve(event.data as never);
        });
        worker.addEventListener("error", (event: ErrorEvent) =>
          resolve({ error: String(event.message) }),
        );
      },
    );
    if (!answer.result) throw new Error(answer.error);
    return answer.result;
  } finally {
    worker.terminate();
  }
}

export interface AnswerComparison {
  readonly queries: number;
  readonly missing: number;
  readonly extra: number;
  readonly empty: boolean;
  readonly differ: number;
  readonly examples: readonly {
    readonly q: string;
    readonly reference: unknown;
    readonly device: unknown;
  }[];
}

export function compareAnswers(
  device: PassAnswers,
  reference: PassAnswers,
): AnswerComparison {
  const differ = reference.flatMap((expected, index) =>
    JSON.stringify(device[index]) === JSON.stringify(expected)
      ? []
      : [
          {
            q: expected.q,
            reference: expected.hits,
            device: device[index]?.hits,
          },
        ],
  );
  return {
    queries: reference.length,
    missing: Math.max(0, reference.length - device.length),
    extra: Math.max(0, device.length - reference.length),
    empty: !reference.some(({ hits }) => hits.length > 0),
    differ: differ.length,
    examples: differ.slice(0, 10),
  };
}
