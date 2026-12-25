import type { CliInput } from "#worker/cli-input.ts";
import type { Effect } from "effect";
import type { CliFlags } from "obsidian";

import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { settleAtEdge } from "@zotlit/plugin-kernel/signal-edge.ts";

export type CliCommandHandler = (
  params: CliInput,
) => Effect.Effect<string, Error>;

export interface CliCommand {
  readonly description: string;
  readonly flags: CliFlags | null;
  readonly handler: CliCommandHandler;
}

export interface CliHost {
  registerCliCommand(name: string, command: CliCommand): void;
}

/** `version` is the version of the running build. */
export type VersionedCliHost = CliHost & { readonly version: string };

export type CliRunner = <E>(
  effect: Effect.Effect<string, E>,
) => Promise<string>;

export function cliRunner(
  bridge: Pick<EffectBridge, "runPromiseExit">,
  signal: AbortSignal,
): CliRunner {
  return async (effect) =>
    settleAtEdge(await bridge.runPromiseExit(effect, { signal }), signal);
}
