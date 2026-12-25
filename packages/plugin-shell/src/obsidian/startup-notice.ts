import { Cause, Effect } from "effect";
import type { PluginManifest } from "obsidian";

import { getHelp } from "@zotlit/obsidian-kit/help-action.ts";
import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { formatErrorMessage } from "@zotlit/obsidian-kit/toast.ts";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { noticeWithDetails, startDetails, supportHost } from "./below-floor.ts";

import { startupFailureOf } from "#core/startup-failure.ts";

export function reportStartupFailure(
  error: unknown,
  manifest: Pick<PluginManifest, "name" | "version">,
): never {
  const failure = startupFailureOf(error);
  if (failure) {
    const plugin = manifest.name;
    new BaseNotice(
      noticeWithDetails({
        title: m.notice_startup_failed({ plugin }),
        lines: [m.notice_startup_failed_detail({ plugin })],
        details: startDetails(supportHost(manifest), [
          `Failed service: ${failure.service}`,
          `Error: ${formatErrorMessage(Cause.squash(failure.cause))}`,
        ]),
        help: getHelp(),
      }),
      0,
    );
    Effect.runSyncWith(logServices)(
      Effect.logError("A service failed to start: {reason}").pipe(
        Effect.annotateLogs({ reason: failure.message, error: failure.cause }),
        withLogCategory("plugin-lifecycle"),
      ),
    );
  }
  throw error;
}
