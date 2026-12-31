import { regex } from "./src/worker/regex.ts";

const AGENT_ENV = [
  "AI_AGENT",
  "ANTIGRAVITY_CONVERSATION_ID",
  "CLAUDE_CODE",
  "CLAUDECODE",
  "CODEX_SANDBOX",
  "CODEX_THREAD_ID",
] as const;

export function isAgentEnvironment(env: NodeJS.ProcessEnv): boolean {
  return AGENT_ENV.some((name) => Boolean(env[name]));
}

export const FULL_RUN_ENV = "ZOTLIT_FULL_RUN";
export const EXIT_FULL_RUN = 79;
const FULL_RUN_REASONS: readonly string[] = ["release", "maintainer"];

export interface UnfocusedRun {
  readonly command: string;
  readonly reason: string;
  readonly instead: string;
}

export type FullRunVerdict =
  | { readonly kind: "pass"; readonly note?: string }
  | { readonly kind: "refused"; readonly message: string };

export const FOCUSED_TEST_COMMAND =
  "pnpm --filter ./packages/<name> exec vitest run <test file>";
export const FOCUSED_JOURNEY_COMMAND =
  'pnpm e2e --project=desktop src/<area>.e2e.ts -t "<case>"';

export function fullRunVerdict(
  run: UnfocusedRun,
  env: NodeJS.ProcessEnv,
): FullRunVerdict {
  if (
    env.GITHUB_ACTIONS ||
    env.ZOTLIT_RUN_CONTAINER ||
    !isAgentEnvironment(env)
  )
    return { kind: "pass" };
  const reason = env[FULL_RUN_ENV];
  if (reason && FULL_RUN_REASONS.includes(reason))
    return {
      kind: "pass",
      note: `${run.command}: a full run by an agent, ${FULL_RUN_ENV}=${reason}.`,
    };
  return {
    kind: "refused",
    message: `${run.command}: refused. ${run.reason} An agent runs only the tests of its change on this computer.
Run instead, from the repository root:
  ${run.instead}
Push the branch for the full run: CI runs the unit tests of each head.
Only for a release, or when the maintainer asks for a full run here, set ${FULL_RUN_ENV}=release or ${FULL_RUN_ENV}=maintainer.`,
  };
}

export function refuseFullRun(run: UnfocusedRun): void {
  const verdict = fullRunVerdict(run, process.env);
  if (verdict.kind === "refused") {
    console.error(verdict.message);
    process.exit(EXIT_FULL_RUN);
  }
  if (verdict.note) console.log(verdict.note);
}

const TEST_FILE = regex(
  "(?:^|[\\\\/])[^.\\\\/][^\\\\/]*\\.[\\w-]+\\.[cm]?[jt]sx?(?::\\d+)?$",
);

/** Vitest takes a filter as a part of a path, so a folder or a word selects many files. */
const namesOnlyTestFiles = (filters: readonly string[]): boolean =>
  filters.length > 0 && filters.every((filter) => TEST_FILE.test(filter));

export interface VitestSelection {
  readonly filenamePattern?: readonly string[] | undefined;
  readonly config?: {
    readonly related?: readonly string[] | undefined;
    readonly changed?: boolean | string | undefined;
  };
}

export function unfocusedVitestRun(
  { filenamePattern, config }: VitestSelection,
  {
    command = "vitest",
    instead = FOCUSED_TEST_COMMAND,
  }: Partial<Pick<UnfocusedRun, "command" | "instead">> = {},
): UnfocusedRun | undefined {
  const { related = [], changed = false } = config ?? {};
  if (
    namesOnlyTestFiles(filenamePattern ?? []) ||
    related.length > 0 ||
    changed !== false
  )
    return undefined;
  return {
    command,
    reason:
      "This run does not name its test files: no file, a folder or a part of a name runs a whole package or folder.",
    instead,
  };
}

export interface JourneyRunner {
  readonly command: string;
  readonly instead: string;
}

export const CONTAINER_JOURNEYS: JourneyRunner = {
  command: "pnpm e2e",
  instead: `${FOCUSED_JOURNEY_COMMAND}
To inspect the app, hold the run with ZOTLIT_E2E_HOLD=1.`,
};
export const ANDROID_JOURNEYS: JourneyRunner = {
  command: "pnpm e2e:mobile",
  instead: 'pnpm e2e:mobile src/mobile/<journey>.mobile.e2e.ts -t "<case>"',
};
export const IOS_READER_JOURNEYS: JourneyRunner = {
  command: "pnpm --filter @zotlit/e2e ios-reader",
  instead:
    'pnpm --filter @zotlit/e2e ios-reader src/ios-reader/<area>.ios.e2e.ts -t "<case>"',
};

export interface JourneySelection {
  readonly files: readonly string[];
  readonly testName?: string | RegExp | undefined;
  readonly held?: boolean;
  readonly repeat?: number;
}

export function unfocusedJourneyRun(
  { command, instead }: JourneyRunner,
  { files, testName, held = false, repeat = 1 }: JourneySelection,
): UnfocusedRun | undefined {
  const named =
    files.length === 1 &&
    namesOnlyTestFiles(files) &&
    testName !== undefined &&
    testName !== "";
  if (repeat > 1)
    return { command, reason: "This run repeats a journey.", instead };
  if (held || named) return undefined;
  return {
    command,
    reason: "This run does not name one journey file and a case (-t).",
    instead,
  };
}
