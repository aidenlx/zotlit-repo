import type { CreatorLine } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";

/** The short names of the creators of a paper, or "" with none. */
export function creatorsText(line: CreatorLine | null): string {
  const names = line?.shortNames.join(", ") ?? "";
  return line?.etAl ? m.query_view_papers_more_creators({ names }) : names;
}
