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

export interface Target {
  readonly dirs: TargetDirs;
  readonly buildSteps: readonly string[];
  readonly floor: number;
  readonly sceneList: () => string;
  readonly copyBuild: (worktree: string, out: string, io: Io) => Promise<void>;
  readonly prepare: (options: {
    reuse: boolean;
    say: (message: string) => void;
  }) => Promise<void>;
  readonly admit: (command: string) => Promise<Disposable | undefined>;
  readonly capture: (options: CaptureOptions) => Promise<string[]>;
}
