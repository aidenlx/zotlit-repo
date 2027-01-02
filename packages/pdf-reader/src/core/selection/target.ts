import type { Held } from "#/core/document/lifetime.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { PlacedWords } from "#/core/selection/model.ts";
import type { ContextTarget } from "#/core/types.ts";
import type { PageView } from "#/core/viewer/viewer.ts";

import { layerRange } from "@zotlit/pdf-structure";

import { rangesOf } from "#/core/selection/model.ts";
import { orderedEnds } from "#/core/selection/span.ts";
import { placeLink } from "#/core/subpath/quoted.ts";

export async function wordsTarget(
  { selected, span }: PlacedWords,
  {
    held,
    host,
    view,
  }: {
    readonly held: Held;
    readonly host: ReaderHost;
    readonly view: (pageIndex: number) => PageView | null;
  },
): Promise<ContextTarget> {
  const [{ pageIndex, offset: from }, last] = orderedEnds(span);
  const quoted = held.passages.anchorOf(
    rangesOf(span, (at) => held.chars.get(at)),
  );
  const firstView = view(pageIndex);
  const chars = held.chars.get(pageIndex);
  const indexes =
    host.linksPosition && firstView && chars && last.pageIndex === pageIndex
      ? await held.links.linkText(firstView, (layerText) =>
          layerRange(layerText, chars, { from, to: last.offset }),
        )
      : null;
  return {
    kind: "text",
    text: selected.text,
    pageIndex,
    link: placeLink(
      pageIndex,
      quoted,
      indexes && `selection=${indexes.join(",")}`,
    ),
  };
}
