import type { Box, Point, Span } from "./gestures.ts";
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
  touchable(scroller: Box): Promise<Box>;
  pinch(at: Point, span: Span): Promise<void>;
  readonly strokes: Record<1 | -1, number>;
  flick(
    at: Point,
    height: number,
    move: { strokes: number; way: 1 | -1 },
  ): Promise<void>;
  flickThenPinch?(
    at: Point,
    height: number,
    span: { near: number; far: number },
  ): Promise<void>;
  /** On Android the GPU work is in the app process, so no GPU process can end alone. */
  readonly hasGpuProcess?: boolean;
  watchMemory?(): Promise<MemoryMonitor>;
}
