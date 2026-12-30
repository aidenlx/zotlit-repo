import type { BundleInfo, Io } from "./bundles.ts";
import type { Theme } from "./capture-folder.ts";
import type { TargetDirs } from "./paths.ts";

export interface CaptureOptions {
  bundle: BundleInfo;
  out: string;
  groups?: readonly string[];
  themes?: readonly Theme[];
  say: (message: string) => void;
}

/** One app whose UI ui-diff compares. */
export interface Target {
  readonly dirs: TargetDirs;
  readonly buildSteps: readonly string[];
  /** The differing pixels that two captures of one build can have. */
  readonly floor: number;
  readonly sceneList: () => string;
  readonly copyBuild: (worktree: string, out: string, io: Io) => Promise<void>;
  /** Makes what both captures read. */
  readonly prepare: (options: {
    reuse: boolean;
    say: (message: string) => void;
  }) => Promise<void>;
  /** Waits until this Mac has room for the app. */
  readonly admit: (command: string) => Promise<Disposable>;
  /** Starts the app on a bundle and captures its scenes; gives the captures that it did not reach. */
  readonly capture: (options: CaptureOptions) => Promise<string[]>;
}
