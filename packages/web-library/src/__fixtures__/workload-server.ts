import { FakeZoteroApi } from "./fake-zotero-api.ts";
import {
  FIXTURE_CONTROL_PREFIX,
  startFakeZoteroServer,
} from "./fake-zotero-server.ts";
import { newApiKey, READ_ALL_ACCESS } from "./scenario.ts";
import type { CaseSelection } from "./workload-cases.ts";
import {
  workloadCases,
  workloadController,
  WorkloadStateError,
} from "./workload-cases.ts";
import type { ProfileName } from "./workload-profiles.ts";

export const WORKLOAD_USER = { userID: 42, username: "reader" } as const;
export const WORKLOAD_CONTROL_PREFIX = `${FIXTURE_CONTROL_PREFIX}/__workloads`;

export interface WorkloadServer extends AsyncDisposable {
  readonly url: string;
  readonly apiKey: string;
  readonly userID: number;
  readonly api: FakeZoteroApi;
  readonly requests: () => number;
  close(): Promise<void>;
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
  const server = await startFakeZoteroServer(api, {
    host,
    port,
    advertisedHost,
    corsControlPrefixes: [WORKLOAD_CONTROL_PREFIX],
    control: (url) => {
      const name = url.searchParams.get("case") ?? "";
      try {
        switch (url.pathname) {
          case `${WORKLOAD_CONTROL_PREFIX}/cases`: {
            const selection: CaseSelection = {
              scale: Number(url.searchParams.get("scale") ?? 1),
              seed: Number(url.searchParams.get("seed") ?? 1),
              optIn: url.searchParams.get("optIn") === "1",
              profiles: (url.searchParams.get("profiles") ?? "")
                .split(",")
                .filter(Boolean) as ProfileName[],
            };
            return Response.json(workloadCases(selection));
          }
          case `${WORKLOAD_CONTROL_PREFIX}/serve`:
            return Response.json({
              ...control.serve(name),
              apiKey,
              userID: api.userID,
              baseUrl: url.origin,
            });
          case `${WORKLOAD_CONTROL_PREFIX}/advance`:
            return Response.json(control.advance(name));
          case `${WORKLOAD_CONTROL_PREFIX}/state`:
            return Response.json(control.state());
          default:
            return Response.json(
              { error: `No workload route ${url.pathname}` },
              { status: 404 },
            );
        }
      } catch (error) {
        return Response.json(
          { error: Error.isError(error) ? error.message : String(error) },
          { status: error instanceof WorkloadStateError ? 409 : 400 },
        );
      }
    },
  });
  return { ...server, apiKey, userID: api.userID, api };
}
