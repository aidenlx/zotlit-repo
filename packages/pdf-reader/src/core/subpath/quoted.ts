import type { PageChars } from "#/core/selection/page-chars.ts";

import type { PageRange, TextLayerSelection } from "@zotlit/pdf-structure";
import {
  anchorOfRanges,
  formatAnchorSubpath,
  offsetsByRects,
  selectedRanges,
} from "@zotlit/pdf-structure";

type Rects = Parameters<typeof offsetsByRects>[1];

export function quotedSubpath(ranges: readonly PageRange[]): string | null {
  const anchor = anchorOfRanges(ranges);
  return anchor && formatAnchorSubpath(anchor);
}

async function charsOf(pageChars: PageChars, pageIndex: number) {
  await pageChars.load(pageIndex);
  return pageChars.get(pageIndex) ?? [];
}

export async function quotedLayers(
  pageChars: PageChars,
  text: string,
  layers: readonly TextLayerSelection[],
): Promise<string | null> {
  const ranges = selectedRanges(
    text,
    await Promise.all(
      layers.map(async (layer) => ({
        layer,
        chars: await charsOf(pageChars, layer.pageIndex),
      })),
    ),
  );
  return ranges && quotedSubpath(ranges);
}

export async function quotedRects(
  pageChars: PageChars,
  pageIndex: number,
  rects: Rects,
): Promise<string | null> {
  const chars = await charsOf(pageChars, pageIndex);
  const offsets = offsetsByRects(chars, rects);
  return offsets && quotedSubpath([{ pageIndex, chars, ...offsets }]);
}
