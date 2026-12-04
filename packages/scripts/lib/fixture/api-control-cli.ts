import type { Argv } from "yargs";

import {
  API_OPERATIONS,
  requestApiControl,
} from "@zotlit/web-library/fake-zotero-api/server";

export function withApiControlCommand(
  cli: Argv,
  writeLine: (line: string) => void = console.log,
) {
  return cli.command(
    "api <address> <operation>",
    "control pauses and keys of a running Mobile Fixture",
    (y) =>
      y
        .positional("address", {
          type: "string",
          demandOption: true,
          describe: "address printed by the Mobile Fixture",
        })
        .positional("operation", {
          choices: API_OPERATIONS,
          demandOption: true,
        })
        .option("seconds", {
          type: "number",
          default: 30,
          describe: "pause or retry duration in seconds",
        })
        .option("key", { type: "string", describe: "Fixture API key" })
        .option("user-id", {
          type: "number",
          describe: "account user ID for add-key",
        }),
    async (argv) => {
      const result = await requestApiControl(argv.address, {
        operation: argv.operation,
        seconds: argv.seconds,
        key: argv.key,
        userID: argv["user-id"],
      });
      writeLine(JSON.stringify(result));
    },
  );
}
