import type { Argv } from "yargs";

import type { FixturePlugin } from "./build.ts";
import type { FixtureLayout } from "./layout.ts";
import {
  controlMobileFixture,
  mobileFixtureVault,
  serveMobileFixture,
} from "./mobile.ts";

export function withMobileFixtureCommands(
  cli: Argv,
  layout: FixtureLayout,
  {
    resolveBundles,
    writeLine = console.log,
  }: {
    resolveBundles: () => Promise<readonly FixturePlugin[]>;
    writeLine?: (line: string) => void;
  },
) {
  return cli.command(
    "mobile",
    "prepare the phone vault and serve the Fixture library through the Fixture Web API",
    (y) =>
      y
        .option("host", {
          type: "string",
          default: "0.0.0.0",
          describe: "The bind address; use 127.0.0.1 for loopback only",
        })
        .option("port", {
          type: "number",
          default: 0,
          describe: "The local port (0 selects a free port)",
        })
        .option("advertise", {
          type: "string",
          describe:
            "The host in the device's URL; defaults to the bind address or the first LAN IPv4 address for 0.0.0.0. Use 10.0.2.2 for an Android emulator",
        })
        .option("tunnel", {
          type: "string",
          describe:
            "An external HTTPS tunnel origin that forwards to the local server (use --port to choose its local port)",
        })
        .conflicts("advertise", "tunnel")
        .command(
          "$0",
          "start the Mobile Fixture",
          () => {},
          async (argv) => {
            await serveMobileFixture(layout, await resolveBundles(), {
              ...argv,
              writeLine,
            });
          },
        )
        .command(
          "reset",
          "return the Mobile Fixture to its start",
          () => {},
          async () => {
            await controlMobileFixture(layout, "reset");
            writeLine(
              `Reset the served library. Phone vault: ${mobileFixtureVault(layout)}`,
            );
          },
        )
        .command(
          "stop",
          "stop the Mobile Fixture server",
          () => {},
          async () => {
            await controlMobileFixture(layout, "stop");
            writeLine("Stopped the Mobile Fixture server.");
          },
        )
        .demandCommand(0, 1),
  );
}
