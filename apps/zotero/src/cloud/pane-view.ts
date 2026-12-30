import type { FluentMessage } from "#lib/l10n.ts";
import type { Fact } from "#prefs/ui/fact-list.tsx";
import type { MeterTone } from "#prefs/ui/meter.tsx";
import type { StatusTone } from "#prefs/ui/status-icon.tsx";

import { storageUsageWords } from "@zotlit/shared/storage-usage";

import type { Failure, Flow } from "./device-flow.ts";
import type { StorageUsage } from "./storage-usage.ts";

export type CloudAction =
  | "account"
  | "cancel"
  | "check-storage"
  | "files"
  | "open-page"
  | "plans"
  | "retry-after-check"
  | "set-up"
  | "stop"
  | "turn-on";

export interface ActionView {
  readonly action: CloudAction;
  readonly label: FluentMessage;
}

export type StorageView =
  | { readonly _tag: "Reading" }
  | { readonly _tag: "Failed"; readonly retry: ActionView }
  | {
      readonly _tag: "Used";
      readonly usedBytes: number;
      readonly quotaBytes: number;
      readonly tone: MeterTone;
      readonly text: FluentMessage;
      readonly facts: readonly Fact[];
    };

export interface StatusView {
  readonly tone: StatusTone;
  readonly title: FluentMessage;
  readonly note?: FluentMessage;
  readonly fileSyncUnchanged?: boolean;
  readonly step?: 1 | 2 | 3;
  readonly userCode?: string;
  readonly storage?: StorageView;
  readonly trail?: readonly ActionView[];
  readonly below?: readonly ActionView[];
}

export type CloudView =
  | { readonly _tag: "SignedOut" }
  | { readonly _tag: "SettingUp"; readonly status: StatusView }
  | {
      readonly _tag: "InUse";
      readonly status: StatusView;
      readonly phoneSetup: "none" | "closed" | "open";
    };

const PLANS: ActionView = {
  action: "plans",
  label: { id: "zotlit-pane-sync-plans" },
};
const FILES: ActionView = {
  action: "files",
  label: { id: "zotlit-pane-sync-files" },
};
const CANCEL: ActionView = {
  action: "cancel",
  label: { id: "zotlit-pane-sync-cancel" },
};
const ACCOUNT: ActionView = {
  action: "account",
  label: { id: "zotlit-pane-sync-account" },
};
const TRY_AGAIN: ActionView = {
  action: "set-up",
  label: { id: "zotlit-pane-try-again" },
};

function failureView(failure: Failure): StatusView {
  const tone = "error";
  switch (failure.reason) {
    case "offline":
      return {
        tone,
        title: { id: "zotlit-pane-sync-failed-offline" },
        note: { id: "zotlit-pane-sync-failed-offline-fix" },
        trail: [TRY_AGAIN],
      };
    case "denied":
      return {
        tone,
        title: { id: "zotlit-pane-sync-failed-denied" },
        fileSyncUnchanged: true,
        trail: [TRY_AGAIN],
      };
    case "expired":
      return {
        tone,
        title: { id: "zotlit-pane-sync-failed-expired" },
        trail: [
          { action: "set-up", label: { id: "zotlit-pane-sync-new-code" } },
        ],
      };
    case "plan-required":
      return {
        tone,
        title: { id: "zotlit-pane-sync-failed-plan" },
        fileSyncUnchanged: true,
        below: [PLANS, TRY_AGAIN],
      };
    case "mint-unknown":
      return {
        tone,
        title: { id: "zotlit-pane-sync-failed-unknown" },
        note: {
          id: "zotlit-pane-sync-failed-unknown-fix",
          args: { name: failure.credentialName },
        },
        fileSyncUnchanged: true,
        below: [
          ACCOUNT,
          {
            action: "retry-after-check",
            label: { id: "zotlit-pane-sync-checked" },
          },
        ],
      };
    case "not-saved":
      return {
        tone,
        title: { id: "zotlit-pane-sync-failed-not-saved" },
        note: {
          id: "zotlit-pane-sync-failed-not-saved-fix",
          args: { name: failure.credentialName },
        },
        fileSyncUnchanged: true,
        below: [ACCOUNT, TRY_AGAIN],
      };
    case "failed":
      return {
        tone,
        title: { id: "zotlit-pane-sync-failed" },
        trail: [TRY_AGAIN],
      };
  }
}

// Must equal storagePlan.fileBytes of ZotLit Cloud.
const LARGEST_FILE_BYTES = 200_000_000;

const NO_UPLOAD: Fact = {
  icon: "cross",
  text: { id: "zotlit-pane-sync-no-upload" },
};
const FREE_SPACE: Fact = {
  icon: "trash",
  text: { id: "zotlit-pane-sync-free-space" },
};

const TURNED_OFF: StatusView = {
  tone: "warning",
  title: { id: "zotlit-pane-sync-off" },
  trail: [{ action: "turn-on", label: { id: "zotlit-pane-sync-turn-on" } }],
};

const ROOM = {
  space: { tone: "ok", title: { id: "zotlit-pane-sync-on" } },
  near: { tone: "warning", title: { id: "zotlit-pane-sync-near-title" } },
  full: { tone: "error", title: { id: "zotlit-pane-sync-full-title" } },
} as const satisfies Record<string, { tone: MeterTone; title: FluentMessage }>;

function usageView(usage: StorageUsage): StatusView {
  switch (usage._tag) {
    case "NoPlan":
      return {
        tone: "error",
        title: { id: "zotlit-pane-sync-no-plan-title" },
        note: { id: "zotlit-pane-sync-no-plan" },
        trail: [PLANS],
      };
    case "Reading":
      return { ...ROOM.space, storage: { _tag: "Reading" }, trail: [FILES] };
    case "Failed":
      return {
        ...ROOM.space,
        storage: {
          _tag: "Failed",
          retry: {
            action: "check-storage",
            label: { id: "zotlit-pane-try-again" },
          },
        },
        trail: [FILES],
      };
    case "Open":
    case "Locked": {
      const { usedBytes, quotaBytes } = usage;
      const { used, limit, left, room } = storageUsageWords(
        usedBytes,
        quotaBytes,
      );
      const storage = {
        _tag: "Used",
        usedBytes,
        quotaBytes,
        text: { id: "zotlit-pane-sync-usage", args: { used, limit } },
      } as const;
      if (usage._tag === "Locked")
        return {
          tone: "error",
          title: { id: "zotlit-pane-sync-locked-title" },
          storage: {
            ...storage,
            tone: "idle",
            facts: [
              NO_UPLOAD,
              {
                icon: "down",
                text: { id: "zotlit-pane-sync-locked-download" },
              },
              { icon: "trash", text: { id: "zotlit-pane-sync-locked-delete" } },
            ],
          },
          trail: [PLANS, FILES],
        };
      const facts: Record<typeof room, readonly Fact[]> = {
        space: [],
        near: [
          ...(quotaBytes - usedBytes < LARGEST_FILE_BYTES
            ? [
                {
                  icon: "cross",
                  text: { id: "zotlit-pane-sync-near", args: { left } },
                } as const,
              ]
            : []),
          FREE_SPACE,
        ],
        full: [
          NO_UPLOAD,
          { icon: "tick", text: { id: "zotlit-pane-sync-full-stay" } },
          FREE_SPACE,
        ],
      };
      return {
        ...ROOM[room],
        storage: { ...storage, tone: ROOM[room].tone, facts: facts[room] },
        trail: [FILES],
      };
    }
  }
}

export function cloudView(flow: Flow, usage: StorageUsage): CloudView {
  switch (flow._tag) {
    case "Idle":
    case "Confirm":
      return { _tag: "SignedOut" };
    case "Requesting":
      return {
        _tag: "SettingUp",
        status: {
          tone: "busy",
          title: { id: "zotlit-pane-sync-connecting" },
          step: 1,
          trail: [CANCEL],
        },
      };
    case "Code":
      return {
        _tag: "SettingUp",
        status: {
          tone: "busy",
          title: { id: "zotlit-pane-sync-code-intro" },
          step: 1,
          userCode: flow.userCode,
          below: [
            {
              action: "open-page",
              label: { id: "zotlit-pane-sync-code-open" },
            },
            CANCEL,
          ],
        },
      };
    case "Minting":
      return {
        _tag: "SettingUp",
        status: {
          tone: "busy",
          title: { id: "zotlit-pane-sync-finishing" },
          step: 2,
        },
      };
    case "Writing":
    case "Verifying":
      return {
        _tag: "SettingUp",
        status: {
          tone: "busy",
          title: { id: "zotlit-pane-sync-verifying" },
          step: 3,
        },
      };
    case "Failed":
      return {
        _tag: "SettingUp",
        status: failureView(flow),
      };
    case "InUse": {
      const withoutPlan = usage._tag === "NoPlan" || usage._tag === "Locked";
      return {
        _tag: "InUse",
        status: flow.enabled || withoutPlan ? usageView(usage) : TURNED_OFF,
        phoneSetup:
          usage._tag === "NoPlan" ? "none" : flow.justMade ? "open" : "closed",
      };
    }
  }
}
