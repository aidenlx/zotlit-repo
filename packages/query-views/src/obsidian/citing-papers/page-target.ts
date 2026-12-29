import type { PageTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";

export const pageTarget = ({
  attachmentKey,
  anchor,
  passage,
}: Omit<PageTarget, "kind">): PageTarget => ({
  kind: "page",
  attachmentKey,
  anchor,
  passage,
});
