import { Schema } from "effect";

import type { AnnotationColorName } from "@zotlit/db";

import { partialRecord } from "./partial-record.ts";

export const HIGHLIGHT_EMOJI = ["🔴", "🟠", "🟡", "🟢", "🔵", "🟣"] as const;

const defaultOutput = {
  red: "🔴",
  orange: "🟠",
  yellow: "🟡",
  green: "🟢",
  blue: "🔵",
  purple: "🟣",
  magenta: "mark",
  gray: "mark",
  plum: "mark",
} as const satisfies Record<AnnotationColorName, string>;

export const HIGHLIGHT_COLORS = Object.keys(
  defaultOutput,
) as AnnotationColorName[];
const highlightColor = Schema.Literals(HIGHLIGHT_COLORS);

const highlightMapping = Schema.Struct({
  output: Schema.Literals(["mark", ...HIGHLIGHT_EMOJI, "custom"]),
  customEmoji: Schema.String,
});
export type HighlightMapping = typeof highlightMapping.Type;

export const highlightMappingsSchema = partialRecord(
  highlightColor,
  highlightMapping,
);
export type HighlightMappings = typeof highlightMappingsSchema.Type;

// Copied from valibot 1.5.0, which adapted it from slevithan/emoji-regex-xs.
// © Fabian Hiller, © 2024 Steven Levithan, MIT License. See NOTICE.
const EMOJI =
  /^(?:[\u{1F1E6}-\u{1F1FF}]{2}|\u{1F3F4}[\u{E0061}-\u{E007A}]{2}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]{1,3}\u{E007F}|(?:\p{Emoji}\u{FE0F}\u{20E3}?|\p{Emoji_Modifier_Base}\p{Emoji_Modifier}?|(?![\p{Emoji_Modifier_Base}\u{1F1E6}-\u{1F1FF}])\p{Emoji_Presentation})(?:\u{200D}(?:\p{Emoji}\u{FE0F}\u{20E3}?|\p{Emoji_Modifier_Base}\p{Emoji_Modifier}?|(?![\p{Emoji_Modifier_Base}\u{1F1E6}-\u{1F1FF}])\p{Emoji_Presentation}))*)+$/u;

const graphemes = new Intl.Segmenter();

export function isHighlightEmoji(value: string): boolean {
  return EMOJI.test(value) && [...graphemes.segment(value)].length === 1;
}

export function getHighlightMapping(
  mappings: HighlightMappings,
  color: AnnotationColorName,
): HighlightMapping {
  return mappings[color] ?? { output: defaultOutput[color], customEmoji: "" };
}

export function highlightEmoji(
  color: string | null | undefined,
  mappings: HighlightMappings = {},
): string | null {
  if (!Schema.is(highlightColor)(color)) return null;
  const { output, customEmoji } = getHighlightMapping(mappings, color);
  if (output === "mark") return null;
  if (output === "custom")
    return isHighlightEmoji(customEmoji) ? customEmoji : null;
  return output;
}
