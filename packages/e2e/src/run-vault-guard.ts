import { beforeEach, expect } from "vitest";

import type { VaultState } from "./case-leftovers.ts";
import { leftOpen, takeBack, vaultState } from "./case-leftovers.ts";
import { captureContainerWindows } from "./container-screenshot.ts";
import { dedicatedDesktop } from "./dedicated-desktop.ts";
import {
  cli,
  refuseRunVaultCalls,
  RunVaultStoppedError,
} from "./obsidian-cli.ts";
import { e2eResultsDir } from "./results-dir.ts";

interface GuardedCase {
  task: {
    id: string;
    fullName: string;
    file: { filepath: string };
    fails?: boolean;
    result?: { state?: string; errors?: readonly unknown[] };
  };
}

const stops = new Map<string, { caseName: string; failure: string }>();

const stopKey = (file: string, vaultId: string): string =>
  `${file}\0${vaultId}`;

function stoppedError(
  file: string,
  vaultId: string,
): RunVaultStoppedError | undefined {
  const stop = stops.get(stopKey(file, vaultId));
  if (!stop) return undefined;
  return new RunVaultStoppedError(
    `Not run: the run vault stopped answering after "${stop.caseName}" failed, so the rest of this file fails at once.\n\nFirst failure:\n${stop.failure}`,
  );
}

function describeError(error: unknown, indent = ""): string {
  if (typeof error !== "object" || error === null)
    return `${indent}${String(error)}`;
  const { name, message, suppressed, cause } = error as Record<string, unknown>;
  const head = [name, message]
    .filter((part) => typeof part === "string" && part !== "")
    .join(": ");
  const lines = [
    `${indent}${(head || JSON.stringify(error)).replaceAll("\n", `\n${indent}  `)}`,
  ];
  const inner = `${indent}  `;
  if (name === "SuppressedError") {
    lines.push(`${inner}suppressed (the case's own failure):`);
    lines.push(describeError(suppressed, `${inner}  `));
    lines.push(`${inner}disposal error:`);
    lines.push(
      describeError((error as { error?: unknown }).error, `${inner}  `),
    );
  }
  if (cause !== undefined) {
    lines.push(`${inner}cause:`);
    lines.push(describeError(cause, `${inner}  `));
  }
  return lines.join("\n");
}

async function answers(vaultId: string): Promise<boolean> {
  try {
    await cli([`vault=${vaultId}`, "eval", "code=1"]);
    return true;
  } catch {
    return false;
  }
}

export function createRunVaultGuard(
  vaultId: () => string,
  {
    leftovers = true,
    restore = "tabs and files",
  }: {
    /**
     * Check after each case for menus, dialogs and popovers left open.
     * @default true
     */
    leftovers?: boolean;
    /**
     * What the guard takes back after each case, a failed one included: it
     * closes the extra tabs and deletes the new files. Use `"tabs"` where a
     * later case reads a file of an earlier one, and `"nothing"` where a later
     * case also uses its tab.
     * @default "tabs and files"
     */
    restore?: "tabs and files" | "tabs" | "nothing";
  } = {},
): {
  before: (context: GuardedCase) => Promise<void>;
  after: (context: GuardedCase) => Promise<void>;
} {
  refuseRunVaultCalls((vault) =>
    stoppedError(expect.getState().testPath ?? "", vault),
  );
  let found: VaultState | undefined;
  let deleted: string[] = [];
  const restoreTo = async (vault: string, state: VaultState) => {
    const result = await takeBack(vault, state, {
      keepFiles: restore === "tabs",
    });
    deleted = result.deleted;
    return result.standing;
  };
  return {
    async before({ task }) {
      found = undefined;
      const vault = vaultId();
      const stopped = stoppedError(task.file.filepath, vault);
      if (stopped) throw stopped;
      if (restore === "nothing") return;
      const state = await vaultState(vault);
      const late = deleted.filter((path) => Object.hasOwn(state.files, path));
      for (const path of late) delete state.files[path];
      found = state;
      // A late write of the last case brought a deleted file back.
      if (late.length > 0)
        expect(
          await restoreTo(vault, found),
          "tabs and files of the last case that the guard could not take back",
        ).toEqual([]);
    },
    async after({ task }) {
      const file = task.file.filepath;
      const vault = vaultId();
      if (stops.has(stopKey(file, vault))) return;
      if (dedicatedDesktop() && task.result?.state === "fail" && !task.fails)
        await captureContainerWindows(e2eResultsDir(), task.id).catch(
          (error: unknown) => {
            console.warn(
              `Could not capture a Run Container window: ${String(error)}`,
            );
          },
        );
      if (!leftovers && !found && task.result?.state !== "fail") return;
      const [open] = await Promise.allSettled([
        leftovers ? leftOpen(vault) : [],
      ]);
      const [standing] = await Promise.allSettled([
        found ? restoreTo(vault, found) : [],
      ]);
      const left: string[] = [];
      const unfinished: unknown[] = [];
      if (open.status === "rejected") unfinished.push(open.reason);
      else left.push(...open.value.map((name) => `left open: ${name}`));
      if (standing.status === "rejected") unfinished.push(standing.reason);
      else
        left.push(...standing.value.map((name) => `not taken back: ${name}`));
      if ((leftovers || found) && unfinished.length === 0) {
        if (left.length > 0)
          throw new Error(
            ["The case left something in the vault", ...left].join("\n  "),
          );
        return;
      }
      if (await answers(vault)) {
        if (unfinished.length > 0)
          throw new Error(
            [
              "The leftovers check or the restore did not finish",
              ...unfinished.map((error) => describeError(error, "  ")),
              ...left.map((name) => `  ${name}`),
            ].join("\n"),
            { cause: unfinished[0] },
          );
        return;
      }
      const failure = [...(task.result?.errors ?? []), ...unfinished]
        .map((error) => `- ${describeError(error, "  ").slice(2)}`)
        .join("\n");
      stops.set(stopKey(file, vault), { caseName: task.fullName, failure });
      throw new Error(
        `The run vault stopped answering after this case, so the rest of this file fails at once.\n\nThis case's failure:\n${failure}`,
      );
    },
  };
}

let registered = false;

/** Fails each case of a journey file that registers no Run Vault Guard, because the tabs and files of its cases would stay for the next case. */
export function requireRunVaultGuard(): void {
  beforeEach(() => {
    if (!registered)
      throw new Error(
        "Register the Run Vault Guard in this file: registerEndToEndRunHooks() from src/e2e-run-lifecycle.ts for the shared Fixture, or registerRunVaultGuard from src/run-vault-guard.ts for a vault of its own.",
      );
  });
}

export function registerRunVaultGuard(
  ...args: Parameters<typeof createRunVaultGuard>
): void {
  registered = true;
  const guard = createRunVaultGuard(...args);
  beforeEach((context) => {
    // Runs after the `afterEach` hooks, so a held run shows what the case left.
    context.onTestFinished(() => guard.after(context));
    return guard.before(context);
  });
}
