import type { PdfReader } from "@zotlit/reader-api";

export type HostedReader = Pick<
  PdfReader,
  | "root"
  | "container"
  | "state"
  | "document"
  | "textSelection"
  | "pageAt"
  | "renderedPages"
  | "navigate"
  | "slot"
  | "focus"
  | "on"
>;
