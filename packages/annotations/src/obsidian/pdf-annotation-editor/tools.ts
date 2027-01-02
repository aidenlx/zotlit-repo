import { Schema, SchemaGetter } from "effect";

import type { ResolvedAnnotationTypeName } from "@zotlit/db";
import {
  ANNOTATION_COLORS,
  isColor,
  withRecentColor,
} from "@zotlit/plugin-kernel/annotation-colors.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { partialRecord } from "@zotlit/plugin-kernel/partial-record.ts";
import type { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { SliderRange } from "@zotlit/ui/slider/model.ts";
import { nearestIn } from "@zotlit/ui/slider/model.ts";

export const ANNOTATION_TOOLS = [
  "highlight",
  "underline",
  "note",
  "text",
  "image",
  "ink",
] as const satisfies readonly ResolvedAnnotationTypeName[];

export type AnnotationTool = (typeof ANNOTATION_TOOLS)[number];

export const MARK_TOOLS = [
  "highlight",
  "underline",
  "note",
  "text",
  "image",
  "ink",
] as const;

export type MarkTool = (typeof MARK_TOOLS)[number];

export const TOOL_GESTURES = {
  highlight: "selection",
  underline: "selection",
  note: "click",
  text: "click",
  image: "rectangle",
  ink: "stroke",
} as const satisfies Record<
  MarkTool,
  "selection" | "click" | "rectangle" | "stroke"
>;

type ToolGesture = (typeof TOOL_GESTURES)[MarkTool];

export function gestureOf(armed: MarkTool | null): ToolGesture | null {
  return armed === null ? null : TOOL_GESTURES[armed];
}

export type SelectionTool = {
  [T in MarkTool]: (typeof TOOL_GESTURES)[T] extends "selection" ? T : never;
}[MarkTool];

export function isSelectionTool(tool: MarkTool | null): tool is SelectionTool {
  return gestureOf(tool) === "selection";
}

export type ClickTool = {
  [T in MarkTool]: (typeof TOOL_GESTURES)[T] extends "click" ? T : never;
}[MarkTool];

export function isClickTool(tool: MarkTool | null): tool is ClickTool {
  return gestureOf(tool) === "click";
}

export function selectionToolOf(armed: MarkTool | null): SelectionTool {
  return isSelectionTool(armed) ? armed : "highlight";
}

export function defaultToolColor(tool: AnnotationTool): string {
  return tool === "ink" ? ANNOTATION_COLORS[3]! : ANNOTATION_COLORS[0]!;
}

export const TOOL_COLORS_SETTING = "reader.annotation-colors";

export const RECENT_COLORS_SETTING = "reader.recent-colors";

export const annotationToolColorsSchema = partialRecord(
  Schema.Literals(ANNOTATION_TOOLS),
  Schema.String,
);

export type AnnotationToolColors = typeof annotationToolColorsSchema.Type;

export function resolveToolColors(
  stored: AnnotationToolColors = {},
): Record<AnnotationTool, string> {
  return Object.fromEntries(
    ANNOTATION_TOOLS.map((tool) => [
      tool,
      stored[tool] ?? defaultToolColor(tool),
    ]),
  ) as Record<AnnotationTool, string>;
}

export const TOOL_SIZES = {
  ink: {
    setting: "reader.ink-width",
    range: { min: 0.5, max: 12, step: 0.5 },
    default: 2,
  },
  text: {
    setting: "reader.text-font-size",
    range: { min: 8, max: 48, step: 1 },
    default: 14,
  },
} as const satisfies Partial<
  Record<
    MarkTool,
    {
      readonly setting: string;
      readonly range: SliderRange;
      readonly default: number;
    }
  >
>;

export type SizedTool = keyof typeof TOOL_SIZES;

export const isSizedTool = (tool: MarkTool): tool is SizedTool =>
  tool in TOOL_SIZES;

export const toolSizeSchema = (tool: SizedTool): Schema.Codec<number, number> =>
  Schema.Finite.pipe(
    Schema.decode({
      decode: SchemaGetter.transform((size: number) =>
        nearestIn(size, TOOL_SIZES[tool].range),
      ),
      encode: SchemaGetter.passthrough(),
    }),
  );

export interface ToolColorStore {
  current: () => Readonly<Record<AnnotationTool, string>>;
  set: (tool: AnnotationTool, color: string) => void;
  recent: () => readonly string[];
  use: (color: string) => void;
  size: (tool: SizedTool) => number;
  setSize: (tool: SizedTool, size: number) => void;
}

export function toolColorStore(
  settings: Pick<PluginSettings["Service"], "current" | "update">,
  bridge: Pick<EffectBridge, "runSync">,
): ToolColorStore {
  return {
    current: () =>
      resolveToolColors(bridge.runSync(settings.current)[TOOL_COLORS_SETTING]),
    set: (tool: AnnotationTool, color: string) => {
      const stored = bridge.runSync(settings.current)[TOOL_COLORS_SETTING];
      bridge.runSync(
        settings.update({
          [TOOL_COLORS_SETTING]: { ...stored, [tool]: color },
        }),
      );
    },
    recent: () => bridge.runSync(settings.current)[RECENT_COLORS_SETTING],
    use: (color: string) => {
      const stored = bridge.runSync(settings.current)[RECENT_COLORS_SETTING];
      if (isColor(stored[0] ?? null, color)) return;
      bridge.runSync(
        settings.update({
          [RECENT_COLORS_SETTING]: withRecentColor(stored, color),
        }),
      );
    },
    size: (tool: SizedTool) =>
      bridge.runSync(settings.current)[TOOL_SIZES[tool].setting],
    setSize: (tool: SizedTool, size: number) => {
      bridge.runSync(settings.update({ [TOOL_SIZES[tool].setting]: size }));
    },
  };
}
