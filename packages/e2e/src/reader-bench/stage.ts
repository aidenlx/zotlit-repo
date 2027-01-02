import type { Box, Pane, Point, Span, StrokePlan } from "./gestures.ts";
import type { MemorySample } from "./memory.ts";

export interface BuildFolder {
  readonly commit: string;
  readonly folder: string;
}

export interface DeviceVersion {
  readonly model: string;
  readonly os: string;
  readonly webView: string;
}

export interface MemoryMonitor extends Disposable {
  readonly samples: readonly MemorySample[];
}

export interface Stage {
  load(build: BuildFolder): Promise<void>;
  version(): Promise<DeviceVersion>;
  eval<T>(code: string): Promise<T>;
  touchable(pane: Pane): Box;
  pinch(at: Point, span: Span): Promise<void>;
  readonly strokes: Record<1 | -1, number>;
  readonly wheelTurns?: number;
  flick(
    stroke: StrokePlan,
    move: { strokes: number; way: 1 | -1 },
  ): Promise<void>;
  flickThenPinch?(
    stroke: StrokePlan,
    at: Point,
    span: { near: number; far: number },
  ): Promise<void>;
  /** On Android the GPU work is in the app process, so no GPU process can end alone. */
  readonly hasGpuProcess?: boolean;
  watchMemory?(): Promise<MemoryMonitor>;
}
