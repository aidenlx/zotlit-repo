import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { FakeZoteroApi } from "./fake-zotero-api.ts";
import { newApiKey, READ_ALL_ACCESS } from "./scenario.ts";
import type { CaseSelection } from "./workload-cases.ts";
import {
  workloadCases,
  workloadController,
  WorkloadStateError,
} from "./workload-cases.ts";
import type { ProfileName } from "./workload-profiles.ts";

export const WORKLOAD_USER = { userID: 42, username: "reader" } as const;

export interface WorkloadServer extends AsyncDisposable {
  readonly url: string;
  readonly apiKey: string;
  readonly userID: number;
  readonly api: FakeZoteroApi;
  close(): Promise<void>;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, POST, OPTIONS",
  "access-control-allow-headers":
    "Authorization, Content-Type, If-Modified-Since-Version, Zotero-API-Key, Zotero-API-Version, Zotero-Schema-Version",
  "access-control-max-age": "86400",
};

function json(outgoing: ServerResponse, status: number, body: unknown): void {
  outgoing.writeHead(status, { ...CORS, "Content-Type": "application/json" });
  outgoing.end(JSON.stringify(body));
}

async function answer(
  {
    api,
    origin,
    control,
    apiKey,
  }: {
    api: FakeZoteroApi;
    origin: string;
    control: ReturnType<typeof workloadController>;
    apiKey: string;
  },
  incoming: IncomingMessage,
  outgoing: ServerResponse,
): Promise<void> {
  const url = new URL(incoming.url ?? "/", origin);
  if (incoming.method === "OPTIONS") {
    outgoing.writeHead(204, CORS);
    outgoing.end();
    return;
  }
  if (url.pathname.startsWith("/__workloads/")) {
    const name = url.searchParams.get("case") ?? "";
    try {
      switch (url.pathname) {
        case "/__workloads/cases": {
          const selection: CaseSelection = {
            scale: Number(url.searchParams.get("scale") ?? 1),
            seed: Number(url.searchParams.get("seed") ?? 1),
            optIn: url.searchParams.get("optIn") === "1",
            profiles: (url.searchParams.get("profiles") ?? "")
              .split(",")
              .filter(Boolean) as ProfileName[],
          };
          return json(outgoing, 200, workloadCases(selection));
        }
        case "/__workloads/serve":
          return json(outgoing, 200, {
            ...control.serve(name),
            apiKey,
            userID: api.userID,
            baseUrl: origin,
          });
        case "/__workloads/advance":
          return json(outgoing, 200, control.advance(name));
        case "/__workloads/state":
          return json(outgoing, 200, control.state());
        default:
          return json(outgoing, 404, {
            error: `No workload route ${url.pathname}`,
          });
      }
    } catch (error) {
      return json(outgoing, error instanceof WorkloadStateError ? 409 : 400, {
        error: Error.isError(error) ? error.message : String(error),
      });
    }
  }
  const headers = new Headers();
  for (const [header, value] of Object.entries(incoming.headers)) {
    if (typeof value === "string") headers.set(header, value);
    else if (Array.isArray(value)) headers.set(header, value.join(", "));
  }
  const response = await api.handle(
    new Request(url, { method: incoming.method ?? "GET", headers }),
  );
  const body = Buffer.from(await response.arrayBuffer());
  const exposed = [...response.headers.keys()].join(", ");
  outgoing.writeHead(response.status, {
    ...CORS,
    "access-control-expose-headers": exposed,
    ...Object.fromEntries(response.headers),
  });
  outgoing.end(body);
}

export async function startWorkloadServer({
  host = "127.0.0.1",
  port = 0,
  advertisedHost = host,
}: {
  readonly host?: string;
  readonly port?: number;
  readonly advertisedHost?: string;
} = {}): Promise<WorkloadServer> {
  const api = new FakeZoteroApi(WORKLOAD_USER);
  const apiKey = newApiKey();
  api.addKey(apiKey, READ_ALL_ACCESS);
  const control = workloadController(api);
  let origin = "";
  const server = createServer((incoming, outgoing) => {
    answer({ api, origin, control, apiKey }, incoming, outgoing).catch(
      (error: unknown) => {
        outgoing.writeHead(500, { ...CORS, "Content-Type": "text/plain" });
        outgoing.end(Error.isError(error) ? error.message : String(error));
      },
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address() as AddressInfo;
  origin = `http://${advertisedHost}:${address.port}`;
  api.baseUrl = origin;
  let closed: Promise<void> | undefined;
  const close = () =>
    (closed ??= new Promise<void>((resolve, reject) => {
      server.closeAllConnections();
      server.close((error) => (error ? reject(error) : resolve()));
    }));
  return {
    url: origin,
    apiKey,
    userID: api.userID,
    api,
    close,
    [Symbol.asyncDispose]: close,
  };
}
