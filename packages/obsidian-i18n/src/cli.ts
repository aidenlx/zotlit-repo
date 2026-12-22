import yargs from "yargs";

import type { CompileOptions } from "./compiler.ts";
import { compile } from "./compiler.ts";

export type CliIo = {
  cwd: string;
  stdout: Pick<NodeJS.WriteStream, "write">;
  stderr: Pick<NodeJS.WriteStream, "write">;
};

export async function runCli(
  argv: readonly string[],
  io: CliIo = {
    cwd: process.cwd(),
    stdout: process.stdout,
    stderr: process.stderr,
  },
): Promise<void> {
  const last = (value: string | string[]) => [value].flat().at(-1);
  await yargs([...argv])
    .scriptName("obsidian-i18n")
    .command(
      "compile",
      "Compile the message catalog into typed wrappers and Language Packs.",
      (y) =>
        y
          .option("project", {
            type: "string",
            requiresArg: true,
            coerce: last,
            describe: "the Inlang project",
          })
          .option("output", {
            type: "string",
            requiresArg: true,
            coerce: last,
            describe: "the folder to write",
          })
          .option("exclude-prefix", {
            type: "string",
            array: true,
            nargs: 1,
            default: [],
            describe: "leave out the messages with this prefix",
          })
          .option("include-prefix", {
            type: "string",
            array: true,
            nargs: 1,
            describe: "compile only the messages with this prefix",
          })
          .option("include-message", {
            type: "string",
            array: true,
            nargs: 1,
            default: [],
            describe: "also compile this message",
          })
          .option("target-locale-prefix", {
            type: "string",
            array: true,
            nargs: 1,
            default: [],
            describe:
              "render the messages with this prefix in the target locale",
          }),
      (options) =>
        runCompile(
          {
            root: io.cwd,
            project: options.project,
            output: options.output,
            excludeMessagePrefixes: options.excludePrefix,
            includeMessagePrefixes: options.includePrefix,
            includeMessages: options.includeMessage,
            targetLocaleMessagePrefixes: options.targetLocalePrefix,
          },
          io,
        ),
    )
    .demandCommand(1, 1)
    .strict()
    .version(false)
    .fail(false)
    .parse();
}

async function runCompile(options: CompileOptions, io: CliIo): Promise<void> {
  const result = await compile(options);
  io.stdout.write(`Generated ${result.messageCount} Message wrappers\n`);
  if (result.warnings.length > 0) {
    io.stderr.write(`${result.warnings.join("\n")}\n`);
  }
}
