import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";

type PageTarget = Extract<OpenTarget, { kind: "page" }>;

export const pageTarget = ({
  attachmentKey,
  anchor,
}: Omit<PageTarget, "kind">): PageTarget => ({
  kind: "page",
  attachmentKey,
  anchor,
});
