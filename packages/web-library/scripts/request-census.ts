import type { WebApiFetch } from "#__fixtures__/fake-zotero-api.ts";
import type { LibraryCounts } from "#__fixtures__/workload-cases.ts";
import type { DownloadReport } from "#index.ts";
import { Effect, Redacted } from "effect";
import { setTimeout as sleep } from "node:timers/promises";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { closeState, createReplica, drain } from "@zotlit/db/replica";
import { openNodeReplica } from "@zotlit/db/replica/parity-pair";

import { layerWebApiFetch } from "#__fixtures__/fake-zotero-api.ts";
import {
  expectReplicaInvariants,
  isBuilding,
  runClose,
} from "#__fixtures__/harness.ts";
import {
  CHANGE_SET_NAMES,
  PROFILE_NAMES,
} from "#__fixtures__/workload-profiles.ts";
import {
  startWorkloadServer,
  WORKLOAD_CONTROL_PREFIX,
} from "#__fixtures__/workload-server.ts";
import {
  deltaSteps,
  downloadReplica,
  MAX_OBJECTS_PER_REQUEST,
  OBJECTS_PER_REQUEST,
  stageOn,
} from "#index.ts";

const PHASES = [
  "first sync",
  "later sync, after the change set",
  "sync with no change",
] as const;

const options = yargs(hideBin(process.argv))
  .scriptName("request-census")
  .usage("$0 [--case <name>] [--objects-per-request <n>] [--budget-mib <n>]")
  .option("case", {
    type: "string",
    default: "small@2#1/scattered-edits",
    describe: "The Replica Workload case",
  })
  .option("objects-per-request", {
    type: "number",
    default: OBJECTS_PER_REQUEST,
    describe: `The objectsPerRequest of the sync, ${MAX_OBJECTS_PER_REQUEST} at most`,
  })
  .option("budget-mib", {
    type: "number",
    describe:
      "The memory budget of the sync in MiB; one request holds at most one object for each 512 KiB of it. Defaults to the budget of this host",
  })
  .option("check", {
    type: "boolean",
    default: false,
    describe:
      "Check the replica invariants after each apply; slow on a large library",
  })
  .epilogue(
    [
      "Counts the requests that the sync sends to the fake Zotero Web API, by request shape, for these syncs in order:",
      ...PHASES.map((phase) => `  ${phase}`),
      "",
      "Case name: <profile>@<scale>#<seed>/<change>, such as large@1#1/scattered-edits.",
      `Profiles: ${PROFILE_NAMES.join(", ")}.`,
      `Change sets: ${CHANGE_SET_NAMES.join(", ")}.`,
      "",
      "Prints one block for each sync and one result line. Fails when a request has an answer other than 200 or 304, when the first sync asks for a number of keys other than the number of objects, or when the last sync finds a change.",
    ].join("\n"),
  )
  .strict()
  .help()
  .parseSync();

interface Sent {
  readonly shape: string;
  readonly status: number;
  readonly bytes: number;
  readonly keys: number;
}

function shapeOf(url: URL, headers: Readonly<Record<string, string>>) {
  const path = url.pathname.replace(/(?<=^\/(?:users|groups)\/)\d+/, "<id>");
  let keys = 0;
  const query = [...url.searchParams].map(([name, value]) => {
    if (name === "itemKey" || name === "collectionKey") {
      keys = value.split(",").filter(Boolean).length;
      return `${name}=<keys>`;
    }
    if (name === "limit") return "limit=<n>";
    if (name === "since") return value === "0" ? "since=0" : "since=<v>";
    return `${name}=${value}`;
  });
  const conditional = Object.keys(headers).some(
    (name) => name.toLowerCase() === "if-modified-since-version",
  );
  const search = query.length > 0 ? `?${query.join("&")}` : "";
  return {
    shape: `GET ${path}${search}${conditional ? " [If-Modified-Since-Version]" : ""}`,
    keys,
  };
}

await using server = await startWorkloadServer();
const control = async (route: string) => {
  const url = new URL(`${WORKLOAD_CONTROL_PREFIX}/${route}`, server.url);
  url.searchParams.set("case", options.case);
  const response = await fetch(url, { method: "POST" });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
};

const { library } = (await control("serve")) as { library: LibraryCounts };
using stack = new DisposableStack();
const replica = stack.adopt(openNodeReplica(), (opened) => opened.close());
createReplica(replica.db);

let sent: Sent[] = [];
let inFlight = 0;
let mostInFlight = 0;
const record: WebApiFetch = async (url, init) => {
  const { shape, keys } = shapeOf(url, init.headers);
  inFlight++;
  mostInFlight = Math.max(mostInFlight, inFlight);
  try {
    const response = await fetch(url, init);
    const body = await response.arrayBuffer();
    sent.push({ shape, status: response.status, bytes: body.byteLength, keys });
    return new Response(response.status === 304 ? null : body, {
      status: response.status,
      headers: response.headers,
    });
  } finally {
    inFlight--;
  }
};

function apply(report: DownloadReport) {
  const { db } = replica;
  if (isBuilding(db)) {
    if (report.built.length > 0 || closeState(db) === "started")
      runClose(db, { built: report.built, listed: report.listed });
  } else if (report.changes) {
    const { changes } = report;
    db.transaction(() =>
      drain(deltaSteps(db, changes, { now: Temporal.Now.instant() })),
    );
  }
  if (options.check) expectReplicaInvariants(db, { complete: true });
}

async function sync(phase: (typeof PHASES)[number]) {
  sent = [];
  mostInFlight = 0;
  const before = server.requests();
  const report = await Effect.runPromise(
    downloadReplica(stageOn(replica.db), {
      build: isBuilding(replica.db),
      apiKey: Redacted.make(server.apiKey),
      baseUrl: server.url,
      objectsPerRequest: options.objectsPerRequest,
      ...(options.budgetMib !== undefined && {
        budgetBytes: options.budgetMib * 1024 ** 2,
      }),
    }).pipe(Effect.provide(layerWebApiFetch(record))),
  );
  apply(report);
  await sleep(250);
  const requests = server.requests() - before;
  const refused = sent.filter(
    ({ status }) => status !== 200 && status !== 304,
  ).length;
  const failed = report.libraries.filter(
    ({ outcome }) => outcome === "failed",
  ).length;
  const keys = sent.reduce((sum, request) => sum + request.keys, 0);
  console.log(
    `${phase}: ${requests} requests, ${keys} keys, ${mostInFlight} requests at a time at most`,
  );
  for (const [shape, group] of Map.groupBy(sent, (request) => request.shape)) {
    const largest = Math.max(...group.map((request) => request.bytes));
    console.log(
      `${String(group.length).padStart(6)}  ${shape}  (largest answer ${largest} B)`,
    );
  }
  if (refused > 0 || failed > 0 || requests !== sent.length)
    throw new Error(
      `${phase}: ${refused} requests had an answer other than 200 or 304, ${failed} libraries failed, and the server counted ${requests} requests for ${sent.length} answers. Run one sync of this case in a test to see the failure`,
    );
  return { requests, keys, report };
}

console.log(
  `${options.case}: ${library.objects} objects in ${library.libraries} libraries, objectsPerRequest ${options.objectsPerRequest}`,
);
const first = await sync(PHASES[0]);
if (first.keys !== library.objects)
  throw new Error(
    `The first sync asked for ${first.keys} keys and the libraries hold ${library.objects} objects. Compare the version lists with the libraries of the case`,
  );
await control("advance");
const later = await sync(PHASES[1]);
const idle = await sync(PHASES[2]);
if (idle.report.libraries.some(({ outcome }) => outcome !== "unchanged"))
  throw new Error(
    "The last sync found a change in a library that did not change. Check that the sync before it committed its version",
  );
console.log(
  `request-census: pass: ${first.requests} requests for the first sync, ${later.requests} for the later sync, ${idle.requests} for the sync with no change`,
);
