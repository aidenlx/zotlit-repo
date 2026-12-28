import type { Held } from "#/core/document/lifetime.ts";

import type { PageRange, TextLayerSelection } from "@zotlit/pdf-structure";
import {
  formatAnchorSubpath,
  offsetsByRects,
  selectedRanges,
} from "@zotlit/pdf-structure";

type Rects = Parameters<typeof offsetsByRects>[1];

type OpenFile = Pick<Held, "chars" | "passages">;

export async function quotedSubpath(
  { passages }: Pick<OpenFile, "passages">,
  ranges: readonly PageRange[],
): Promise<string | null> {
  const anchor = await passages.anchorOf(ranges);
  return anchor && formatAnchorSubpath(anchor);
}

export const withPosition = (
  subpath: string,
  position: string | null,
): string => (position === null ? subpath : `${subpath}&${position}`);

async function charsOf({ chars }: OpenFile, pageIndex: number) {
  await chars.load(pageIndex);
  return chars.get(pageIndex) ?? [];
}

export async function quotedLayers(
  file: OpenFile,
  text: string,
  layers: readonly TextLayerSelection[],
): Promise<string | null> {
  const ranges = selectedRanges(
    text,
    await Promise.all(
      layers.map(async (layer) => ({
        layer,
        chars: await charsOf(file, layer.pageIndex),
      })),
    ),
  );
  return ranges && quotedSubpath(file, ranges);
}

export async function quotedRects(
  file: OpenFile,
  pageIndex: number,
  rects: Rects,
): Promise<string | null> {
  const chars = await charsOf(file, pageIndex);
  const offsets = offsetsByRects(chars, rects);
  return offsets && quotedSubpath(file, [{ pageIndex, chars, ...offsets }]);
}
