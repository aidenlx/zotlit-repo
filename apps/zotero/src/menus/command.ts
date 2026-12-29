import type { LaunchError } from "#kit/launcher.ts";
import { Effect, FiberSet } from "effect";

import { failureFacts } from "@zotlit/shared/log-text";
import { withLogCategory } from "@zotlit/shared/logging";

/** Zotero does not wait for the command of a menu entry, so a failure ends in the log. */
export const commandRunner = <R = never>() =>
  Effect.map(
    FiberSet.makeRuntime<R>(),
    (run) =>
      (command: Effect.Effect<void, LaunchError, R>): void => {
        run(
          command.pipe(
            Effect.catchCause((cause) =>
              Effect.logError("menu command failed").pipe(
                Effect.annotateLogs({ ...failureFacts(cause) }),
                withLogCategory("menus"),
              ),
            ),
          ),
        );
      },
  );
