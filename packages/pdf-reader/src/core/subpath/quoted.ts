import type { Held } from "#/core/document/lifetime.ts";

import type { TextLayerSelection, WrittenAnchor } from "@zotlit/pdf-structure";
import {
  formatAnchorSubpath,
  offsetsByRects,
  selectedRanges,
} from "@zotlit/pdf-structure";

type Rects = Parameters<typeof offsetsByRects>[1];

type OpenFile = Pick<Held, "chars" | "passages">;

export interface PlaceLink {
  readonly draft: string;
  readonly final: () => Promise<string>;
}

export function placeLink(
  pageIndex: number,
  anchor: WrittenAnchor | null,
  position: string | null,
): PlaceLink {
  const withPosition = (subpath: string) =>
    position === null ? subpath : `${subpath}&${position}`;
  if (anchor === null) {
    const draft = withPosition(`#page=${pageIndex + 1}`);
    return { draft, final: async () => draft };
  }
  return {
    draft: withPosition(formatAnchorSubpath(anchor.draft)),
    final: async () => withPosition(formatAnchorSubpath(await anchor.final())),
  };
}

async function charsOf({ chars }: OpenFile, pageIndex: number) {
  await chars.load(pageIndex);
  return chars.get(pageIndex) ?? [];
}

export async function quotedLayers(
  file: OpenFile,
  text: string,
  layers: readonly TextLayerSelection[],
): Promise<WrittenAnchor | null> {
  const ranges = selectedRanges(
    text,
    await Promise.all(
      layers.map(async (layer) => ({
        layer,
        chars: await charsOf(file, layer.pageIndex),
      })),
    ),
  );
  return ranges && file.passages.anchorOf(ranges);
}

export async function quotedRects(
  file: OpenFile,
  pageIndex: number,
  rects: Rects,
): Promise<WrittenAnchor | null> {
  const chars = await charsOf(file, pageIndex);
  const offsets = offsetsByRects(chars, rects);
  return offsets && file.passages.anchorOf([{ pageIndex, chars, ...offsets }]);
}
