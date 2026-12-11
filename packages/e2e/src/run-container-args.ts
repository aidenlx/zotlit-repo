import { HOLD_ENV } from "./hold-mode.ts";
import { E2E_PERFORMANCE_ENV } from "./performance-mode.ts";
import { SECRET_PREFIX, WALK_ENV } from "./walk/walk-mode.ts";

export const VNC_ENV = "ZOTLIT_E2E_VNC";
export const OWNER_LABEL = "org.zotlit.e2e.owner";
export const WORKTREE_LABEL = "org.zotlit.e2e.worktree";

export interface RunContainerInput {
  uid: number;
  gid: number;
  /** The worktree id of disk-gc.ts. */
  worktree: string;
  ownerPid: number;
  workspaceRoot: string;
  results: string;
  arch: string;
  /** The volume of this worktree, or undefined when another run of the worktree is live. */
  worktreeVolume: string | undefined;
  repeat: number;
  hostEnv: Readonly<Record<string, string | undefined>>;
  /** The host port of the opt-in VNC view. */
  vnc: string | undefined;
  imageTag: string;
  vitestArgs: readonly string[];
}

/** The arguments of `docker run` for the Run Container. */
export function runContainerArgs(input: RunContainerInput): string[] {
  const { uid, gid, worktree, results, worktreeVolume, vnc } = input;
  return [
    "run",
    "--rm",
    "--init",
    "--user",
    `${uid}:${gid}`,
    "--group-add",
    "1000",
    "--interactive",
    "--memory=4g",
    "--shm-size=1g",
    "--name",
    `zotlit-e2e-${worktree.slice(0, 12)}-${input.ownerPid}`,
    "--label",
    `${WORKTREE_LABEL}=${worktree}`,
    "--label",
    `${OWNER_LABEL}=${input.ownerPid}`,
    "--mount",
    `type=bind,source=${input.workspaceRoot},target=/source,readonly`,
    "--mount",
    `type=bind,source=${results},target=/results`,
    "--mount",
    `type=volume,source=zotlit-e2e-pnpm-${input.arch}-u${uid},target=/pnpm-store`,
    ...(worktreeVolume === undefined
      ? []
      : [
          "--mount",
          `type=volume,source=${worktreeVolume},target=/workspace/worktree`,
        ]),
    "--env",
    "ZOTLIT_E2E_RESULTS=/results",
    "--env",
    `ZOTLIT_E2E_HOST_RESULTS=${results}`,
    "--env",
    "ANNOTATION_SUGGESTER_ENABLED",
    "--env",
    E2E_PERFORMANCE_ENV,
    "--env",
    HOLD_ENV,
    "--env",
    WALK_ENV,
    ...(input.repeat > 1 ? ["--env", `ZOTLIT_E2E_REPEAT=${input.repeat}`] : []),
    ...Object.keys(input.hostEnv)
      .filter((name) => name.startsWith(SECRET_PREFIX))
      .flatMap((name) => ["--env", name]),
    ...(vnc ? ["--publish", `127.0.0.1:${vnc}:5900`, "--env", VNC_ENV] : []),
    input.imageTag,
    ...input.vitestArgs,
  ];
}
