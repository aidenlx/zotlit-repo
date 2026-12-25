import { Cause } from "effect";
import type { SettingDefinition } from "obsidian";

import { formatErrorMessage } from "@zotlit/obsidian-kit/toast.ts";
import type { DeferredOutcome } from "@zotlit/plugin-kernel/graph-built.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { SettingsKey } from "./context.ts";

export function loadText(
  outcome: DeferredOutcome<unknown, unknown>,
): string | null {
  switch (outcome.state) {
    case "waiting":
    case "running":
      return m.settings_value_loading();
    case "failed":
      return m.settings_value_failed({
        reason: formatErrorMessage(Cause.squash(outcome.cause)),
      });
    case "ready":
      return null;
  }
}

export function loadRows(
  outcome: DeferredOutcome<unknown, unknown>,
  row: { readonly id: string; readonly name: string },
): SettingDefinition<SettingsKey>[] {
  const text = loadText(outcome);
  return text === null ? [] : [{ ...row, desc: text, searchable: false }];
}
