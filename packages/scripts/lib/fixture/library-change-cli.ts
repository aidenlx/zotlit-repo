import type { Argv } from "yargs";

import {
  LIBRARY_OPERATIONS,
  requestLibraryChange,
} from "@zotlit/web-library/fake-zotero-api/server";

export function withLibraryChangeCommand(
  cli: Argv,
  writeLine: (line: string) => void = console.log,
) {
  return cli.command(
    "change <address> <library-type> <library-id> <operation> <key> [fields]",
    "change the library served by a running Mobile Fixture",
    (y) =>
      y
        .positional("address", {
          type: "string",
          demandOption: true,
          describe: "address printed by the Mobile Fixture",
        })
        .positional("library-type", {
          choices: ["user", "group"] as const,
          demandOption: true,
        })
        .positional("library-id", { type: "number", demandOption: true })
        .positional("operation", {
          choices: LIBRARY_OPERATIONS,
          demandOption: true,
        })
        .positional("key", {
          type: "string",
          demandOption: true,
          describe: "Zotero object key",
        })
        .positional("fields", {
          type: "string",
          default: "{}",
          describe: "JSON object with fields to add or edit",
        }),
    async (argv) => {
      const result = await requestLibraryChange(argv.address, {
        library: { type: argv["library-type"], id: argv["library-id"] },
        operation: argv.operation,
        key: argv.key,
        fields: JSON.parse(argv.fields) as Record<string, unknown>,
      });
      writeLine(JSON.stringify(result));
    },
  );
}
