// PROTOTYPE. The fake data of each state of the pane. The dev switch picks one Cloud scene and one Database scene.
import type { FailReason } from "#cloud/device-flow.ts";
import type { StorageUsage } from "#cloud/storage-usage.ts";
import type { WalCheckpointStatus } from "#notify/freshness.ts";

export type CloudScene =
  | { readonly _tag: "SignedOut"; readonly otherServer?: string }
  | {
      readonly _tag: "Busy";
      readonly step: "connecting" | "finishing" | "verifying";
    }
  | { readonly _tag: "Code"; readonly userCode: string }
  | { readonly _tag: "Failed"; readonly reason: FailReason }
  | {
      readonly _tag: "InUse";
      readonly usage: StorageUsage;
      readonly justMade: boolean;
    };

const GB = 1e9;
const quotaBytes = 10 * GB;
const inUse = (usage: StorageUsage, justMade = false): CloudScene => ({
  _tag: "InUse",
  usage,
  justMade,
});
const failed = (reason: FailReason): CloudScene => ({ _tag: "Failed", reason });

export const CLOUD_SCENES = {
  "signed-out": { _tag: "SignedOut" },
  "signed-out-webdav": {
    _tag: "SignedOut",
    otherServer: "https://dav.example.edu/zotero",
  },
  connecting: { _tag: "Busy", step: "connecting" },
  code: { _tag: "Code", userCode: "BDWP-HQPK" },
  finishing: { _tag: "Busy", step: "finishing" },
  verifying: { _tag: "Busy", step: "verifying" },
  "just-made": inUse({ _tag: "Open", usedBytes: 0, quotaBytes }, true),
  "in-use": inUse({ _tag: "Open", usedBytes: 2.4 * GB, quotaBytes }),
  "usage-reading": inUse({ _tag: "Reading" }),
  "usage-failed": inUse({ _tag: "Failed" }),
  "near-full": inUse({ _tag: "Open", usedBytes: 9.6 * GB, quotaBytes }),
  full: inUse({ _tag: "Open", usedBytes: quotaBytes, quotaBytes }),
  "plan-ended": inUse({ _tag: "Locked", usedBytes: 2.4 * GB, quotaBytes }),
  "no-plan": inUse({ _tag: "NoPlan" }),
  "failed-offline": failed("offline"),
  "failed-denied": failed("denied"),
  "failed-expired": failed("expired"),
  "failed-plan": failed("plan-required"),
  "failed-unknown": failed("mint-unknown"),
  "failed-not-saved": failed("not-saved"),
  failed: failed("failed"),
} as const satisfies Record<string, CloudScene>;

const lastRun = (result: "done" | "failed") => ({
  at: new Date(Date.now() - 2 * 60_000),
  result,
});

export const DATABASE_SCENES = {
  updated: { active: true, automaticEnabled: true, lastRun: lastRun("done") },
  never: { active: true, automaticEnabled: true, lastRun: null },
  off: { active: true, automaticEnabled: false, lastRun: lastRun("done") },
  "update-failed": {
    active: true,
    automaticEnabled: true,
    lastRun: lastRun("failed"),
  },
  "not-wal": { active: false, reason: "not-wal", lastRun: null },
} as const satisfies Record<string, WalCheckpointStatus>;

export type CloudSceneName = keyof typeof CLOUD_SCENES;
export type DatabaseSceneName = keyof typeof DATABASE_SCENES;

export interface SceneChoice {
  readonly cloud: CloudSceneName;
  readonly database: DatabaseSceneName;
}

const has = <T extends object>(table: T, name: unknown): name is keyof T =>
  typeof name === "string" && Object.hasOwn(table, name);

export function sceneChoice(pref: unknown): SceneChoice {
  const [cloud, database] = String(pref).split(" ");
  return {
    cloud: has(CLOUD_SCENES, cloud) ? cloud : "signed-out",
    database: has(DATABASE_SCENES, database) ? database : "updated",
  };
}

export const LOGIN = {
  scheme: "https://",
  address: "storage.zotlit.com",
  username: "zt-7f3k9q2m",
  password: "mulberry-lantern-quartz-52",
  name: "Zotero on Ada's MacBook",
};
