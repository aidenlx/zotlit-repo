import { networkInterfaces } from "node:os";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import {
  CHANGE_SET_NAMES,
  PROFILE_NAMES,
} from "#__fixtures__/workload-profiles.ts";
import {
  startWorkloadServer,
  WORKLOAD_CONTROL_PREFIX,
} from "#__fixtures__/workload-server.ts";

function lanAddress(): string | undefined {
  for (const addresses of Object.values(networkInterfaces()))
    for (const address of addresses ?? [])
      if (address.family === "IPv4" && !address.internal)
        return address.address;
  return undefined;
}

const ROUTES = [
  `GET  ${WORKLOAD_CONTROL_PREFIX}/cases?scale=&seed=&optIn=1&profiles=a,b  the case manifest`,
  `POST ${WORKLOAD_CONTROL_PREFIX}/serve?case=<name>    reset the fake Web API to the base state of the case`,
  `POST ${WORKLOAD_CONTROL_PREFIX}/advance?case=<name>  apply the change set of the case; the next sync downloads it`,
  `GET  ${WORKLOAD_CONTROL_PREFIX}/state                the served case and the library versions`,
];

const options = yargs(hideBin(process.argv))
  .scriptName("workload-server")
  .usage("$0 [--host <address>] [--port <port>] [--advertise <address>]")
  .option("host", {
    type: "string",
    default: "127.0.0.1",
    describe: "The address the server binds; 0.0.0.0 binds every interface",
  })
  .option("port", {
    type: "number",
    default: 0,
    describe: "The port; 0 takes a free port",
  })
  .option("advertise", {
    type: "string",
    describe:
      "The address a client uses in the base URL; defaults to --host, or to this Mac's first LAN IPv4 address when --host is 0.0.0.0",
  })
  .epilogue(
    [
      "Serves the Replica Workload cases from the fake Zotero Web API, with CORS, for a device or a second runner. Cases are generated here in Node; a device only reads them.",
      "",
      "Routes:",
      ...ROUTES.map((route) => `  ${route}`),
      "",
      `Case name: <profile>@<scale>#<seed>/<change>, such as typical@1#1/bulk-tag.`,
      `Profiles: ${PROFILE_NAMES.join(", ")}.`,
      `Change sets: first-build, ${CHANGE_SET_NAMES.join(", ")}.`,
      "",
      "Prints one JSON line: { url, apiKey, userID }.",
    ].join("\n"),
  )
  .strict()
  .help()
  .parseSync();

const advertisedHost =
  options.advertise ??
  (options.host === "0.0.0.0" ? lanAddress() : options.host);
if (!advertisedHost || advertisedHost === "0.0.0.0")
  throw new Error(
    "No LAN address found; pass --advertise <address> so that a device can reach the server",
  );

const server = await startWorkloadServer({
  host: options.host,
  port: options.port,
  advertisedHost,
});
console.log(
  JSON.stringify({
    url: server.url,
    apiKey: server.apiKey,
    userID: server.userID,
  }),
);
