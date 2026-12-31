import { parseCLI } from "vitest/node";
import { hideBin } from "yargs/helpers";

export const FULL_RUN_ENV = "ZOTLIT_E2E_FULL";

export function fullRunRefusal(
  vitestArgs: readonly string[],
  focusedCommand: string,
): string | undefined {
  const { filter, options } = parseCLI(["vitest", "run", ...vitestArgs], {
    allowUnknownOptions: true,
  });
  if (filter.length > 0 || Boolean(options.testNamePattern)) return undefined;
  if (["release", "maintainer"].includes(process.env[FULL_RUN_ENV] ?? ""))
    return undefined;
  return `this command names no journey file and no -t case, so it runs all journeys. Run only the journey that the change updates: ${focusedCommand}. All journeys run only for a release (${FULL_RUN_ENV}=release) or when the maintainer asks for them (${FULL_RUN_ENV}=maintainer).`;
}

export function requireFocusedRun(command: string, file: string): void {
  const [, ...vitestArgs] = hideBin(process.argv);
  const refusal = fullRunRefusal(vitestArgs, `${command} ${file}`);
  if (refusal) throw new Error(`${command}: ${refusal}`);
}
