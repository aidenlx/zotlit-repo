// The arguments and the text output of the probe scripts.
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

/** The arguments in the order of the usage text, for example `<library> <tries> [out]`. An argument that is absent is undefined. */
export function args(usage: string): string[] {
  const names = usage.split(" ").map((name) => name.slice(1, -1));
  const read = yargs(hideBin(process.argv))
    .command(`$0 ${usage}`, "", (command) => {
      for (const name of names) command.positional(name, { type: "string" });
    })
    .strict()
    .parseSync() as Readonly<Record<string, unknown>>;
  return names.map((name) => read[name] as string);
}

export const print = (...parts: readonly unknown[]): void => {
  const words = parts.map((part) =>
    typeof part === "string" ? part : JSON.stringify(part),
  );
  process.stdout.write(`${words.join(" ")}\n`);
};
