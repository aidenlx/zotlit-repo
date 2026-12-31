import type { DateTime } from "effect";

import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  AskedLibrary,
  OnlineAccess,
} from "@zotlit/plugin-services/core/library-source/access.ts";
import type { SettledAccess } from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import { editingGiven } from "@zotlit/plugin-services/obsidian/library-source/online-access.ts";
import type {
  AccessPrompt,
  AnnotationAsking,
} from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import type { LocalApiResult } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { editingCapabilityCopy } from "./capability-copy.ts";
import type { EditingCapability } from "./capability.ts";
import {
  capabilityOfFailure,
  capabilityReason,
  editingOffered,
} from "./capability.ts";
import type { ClosedEdit, UnsentStatus } from "./core/model.ts";
import { librariesText, withoutPermission } from "./online-editing.ts";
import { writeFailureReason } from "./write.ts";

import { libraryWordOf } from "#core/unsent-annotation/delivery.ts";
import {
  refusalText,
  unsentTitle,
  waitingText,
} from "#obsidian/annot-view/card-conflict.ts";

export interface CapabilityNotice {
  title: string;
  lines: readonly string[];
  durationMs?: number;
  action: string | null;
}

export interface AccessNotice extends CapabilityNotice {
  asked: AskedLibrary | null;
}

export function allowEditingNotice(
  result: LocalApiResult<void>,
  now: DateTime.Utc,
): CapabilityNotice | null {
  if (!("failure" in result)) return enabledNotice();
  switch (result.failure.kind) {
    case "not-remembered":
      return {
        ...plainNotice(m.notice_zotero_editing_not_remembered()),
        action: m.capability_enable_editing(),
      };
    case "not-saved":
      return plainNotice(m.notice_zotero_editing_not_saved());
    default: {
      const capability = capabilityOfFailure(result.failure, now);
      return capability.kind === "authorization-required"
        ? null
        : capabilityNotice(capability, now);
    }
  }
}

function askedLines(
  access: OnlineAccess,
  asked: AskedLibrary | null,
): string[] {
  const word = asked
    ? libraryWordOf({ kind: "known", access }, asked.groupID)
    : "open";
  switch (word) {
    case "my-library-lost":
    case "group-lost":
    case "library-read-only":
      return [refusalText({ kind: word })];
    default:
      return [];
  }
}

export const onlineAccessNotice = (
  settled: SettledAccess,
  asked: AskedLibrary | null = null,
): AccessNotice => ({ ...settledNotice(settled, asked), asked });

function settledNotice(
  settled: SettledAccess,
  asked: AskedLibrary | null,
): CapabilityNotice {
  if (settled.kind === "blocked")
    return {
      ...plainNotice(settled.problem),
      action: m.capability_enable_editing(),
    };
  const { access } = settled;
  switch (editingGiven(access, asked)) {
    case "all":
      return enabledNotice();
    case "some": {
      const libraries = librariesText(withoutPermission(access));
      return {
        ...plainNotice(m.notice_online_editing_some()),
        lines: [
          ...askedLines(access, asked),
          ...(libraries
            ? [m.settings_online_editing_no_permission({ libraries })]
            : []),
        ],
        action: m.capability_enable_editing(),
      };
    }
    case "none":
      return {
        ...plainNotice(m.notice_online_editing_none()),
        action: m.capability_enable_editing(),
      };
  }
}

function enabledNotice(): CapabilityNotice {
  return {
    ...plainNotice(m.notice_zotero_editing_enabled()),
    durationMs: 3000,
  };
}

export const accessNotice = ({
  reason,
  action,
  annotationKey,
}: AccessPrompt & AnnotationAsking): AccessNotice => ({
  ...plainNotice(reason),
  lines: [m.notice_unsent_stays()],
  action,
  asked: parseIndexedKey(annotationKey),
});

export function decisionNotice({
  count,
  papers,
  paperTitle,
}: {
  count: number;
  papers: number;
  paperTitle: string;
}): CapabilityNotice {
  return {
    title: m.notice_unsent_decision({ count }),
    lines: [
      paperTitle,
      papers > 1
        ? m.notice_unsent_decision_papers()
        : m.notice_unsent_decision_detail({ count }),
    ],
    action: m.notice_write_conflict_show(),
  };
}

type ClosedEditNews =
  | { readonly kind: "screen-reader"; readonly line: string }
  | {
      readonly kind: "message";
      readonly title: string;
      readonly reason: string;
      readonly text: string;
      readonly status: UnsentStatus | null;
    };

export function closedEditNews(
  closed: ClosedEdit,
  now: DateTime.Utc,
): ClosedEditNews {
  if (closed.kind === "saved")
    return { kind: "screen-reader", line: m.annot_view_edit_saved() };
  const { text } = closed;
  if (closed.kind === "not-kept")
    return {
      kind: "message",
      title: m.notice_write_not_saved(),
      reason: writeFailureReason(closed.reason, now),
      text,
      status: null,
    };
  const { status } = closed;
  if (status.kind === "waiting")
    return { kind: "screen-reader", line: waitingText(status) };
  return { kind: "message", ...decisionText(status), text, status };
}

function decisionText(
  status: Exclude<UnsentStatus, { kind: "waiting" }>,
): Record<"title" | "reason", string> {
  switch (status.kind) {
    case "refused":
      return {
        title: unsentTitle(status),
        reason: refusalText(status.refusal),
      };
    case "question":
      return {
        title: m.notice_write_conflict(),
        reason: m.notice_write_conflict_detail(),
      };
    case "deleted-in-zotero":
      return {
        title: unsentTitle(status),
        reason: m.annot_view_unsent_deleted_prompt(),
      };
  }
}

function plainNotice(title: string): CapabilityNotice {
  return { title, lines: [], action: null };
}

function capabilityNotice(
  capability: EditingCapability,
  now: DateTime.Utc,
): CapabilityNotice {
  const { label, detail } = editingCapabilityCopy(capability, now);
  return { ...plainNotice(label), lines: detail === null ? [] : [detail] };
}

export function otherDataNotice(now: DateTime.Utc): CapabilityNotice {
  const notice = capabilityNotice(
    { kind: "read-only", reason: "server-changed" },
    now,
  );
  return {
    ...notice,
    lines: [m.notice_server_changed_unsent(), ...notice.lines],
    action: m.notice_capability_open_settings(),
  };
}

function blockedGestureAction(capability: EditingCapability): string | null {
  return editingOffered(capability)
    ? m.notice_capability_open_settings()
    : null;
}

export class CapabilityNoticeLedger {
  readonly #now;
  readonly #episodes = new Map<string, Set<string>>();
  readonly #conflictsSpoken = new Set<string>();

  constructor(now: () => DateTime.Utc) {
    this.#now = now;
  }

  openEpisodes(): string[] {
    return [...this.#episodes.keys()];
  }

  refresh(capabilities: ReadonlyMap<string, EditingCapability>): void {
    for (const [attachmentKey, capability] of capabilities) {
      if (capability.kind === "writable") {
        this.#episodes.delete(attachmentKey);
      }
    }
  }

  conflictOffScreen(annotationKey: string): boolean {
    if (this.#conflictsSpoken.has(annotationKey)) return false;
    this.#conflictsSpoken.add(annotationKey);
    return true;
  }

  conflictResolved(annotationKey: string): void {
    this.#conflictsSpoken.delete(annotationKey);
  }

  blockedGesture(
    attachmentKey: string,
    capability: EditingCapability,
  ): CapabilityNotice | null {
    if (capability.kind === "writable") {
      this.#episodes.delete(attachmentKey);
      return null;
    }
    let spoken = this.#episodes.get(attachmentKey);
    if (!spoken) {
      spoken = new Set();
      this.#episodes.set(attachmentKey, spoken);
    }
    const reason = capabilityReason(capability);
    if (spoken.has(reason)) return null;
    spoken.add(reason);

    return {
      ...capabilityNotice(capability, this.#now()),
      action: blockedGestureAction(capability),
    };
  }
}
