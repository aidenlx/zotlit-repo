import { isAgentEnvironment } from "@zotlit/config/focused-run";

export const HOST_OBSIDIAN_ENV = "ZOTLIT_HOST_OBSIDIAN";
export const EXIT_AGENT_ON_HOST = 78;

interface HostRunProcess {
  env: NodeJS.ProcessEnv;
  exit(code: number): never;
}

export function hostObsidianRefusal(
  command: string,
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (
    env.ZOTLIT_RUN_CONTAINER ||
    env[HOST_OBSIDIAN_ENV] ||
    !isAgentEnvironment(env)
  )
    return undefined;
  return `${command}: refused. It drives the Obsidian app of this computer, which the maintainer works in, and an agent runs it.
Use the Run Container:
  1. ZOTLIT_E2E_HOLD=1 pnpm e2e --project=desktop src/<area>.e2e.ts
  2. docker exec <container> node packages/scripts/scripts/obsidian-cli.ts vault=<id> <command>
The steps are in packages/e2e/AGENTS.md#inspect-a-held-run.
Set ${HOST_OBSIDIAN_ENV}=1 only for a problem that only the host app shows.`;
}

export function refuseAgentOnHost(
  command: string,
  host: HostRunProcess = process,
): void {
  const refusal = hostObsidianRefusal(command, host.env);
  if (refusal === undefined) return;
  console.error(refusal);
  host.exit(EXIT_AGENT_ON_HOST);
}
