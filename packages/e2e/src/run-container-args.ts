import { EXCHANGE_PDFS_ENV } from "./annotation-exchange.ts";
import { GPU_RENDER_NODE, GPU_ENV, gpuRequested } from "./gpu-mode.ts";
import { HOLD_ENV } from "./hold-mode.ts";
import { E2E_PERFORMANCE_ENV } from "./performance-mode.ts";
import {
  SECRET_PREFIX,
  WALK_ASK_PERMISSION_ENV,
  WALK_ENV,
} from "./walk/walk-mode.ts";

export const VNC_ENV = "ZOTLIT_E2E_VNC";
/** The cores that one Run Container may use, so that parallel runs share the cores of the machine. */
export const RUN_CONTAINER_CPUS = 4;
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
  /** The CPU limit of the container, or undefined for a performance run, which measures with no limit. */
  cpus: number | undefined;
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
    ...(input.cpus === undefined ? [] : [`--cpus=${input.cpus}`]),
    "--shm-size=1g",
    ...(gpuRequested(input.hostEnv)
      ? ["--device", GPU_RENDER_NODE, "--env", GPU_ENV]
      : []),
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
    "--mount",
    `type=volume,source=zotlit-e2e-turbo-${input.arch}-u${uid},target=/turbo-cache`,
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
    EXCHANGE_PDFS_ENV,
    "--env",
    WALK_ENV,
    "--env",
    WALK_ASK_PERMISSION_ENV,
    ...(input.repeat > 1 ? ["--env", `ZOTLIT_E2E_REPEAT=${input.repeat}`] : []),
    ...Object.keys(input.hostEnv)
      .filter((name) => name.startsWith(SECRET_PREFIX))
      .flatMap((name) => ["--env", name]),
    ...(vnc ? ["--publish", `127.0.0.1:${vnc}:5900`, "--env", VNC_ENV] : []),
    input.imageTag,
    ...input.vitestArgs,
  ];
}
