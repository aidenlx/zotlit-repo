import { ANNOTATIONS, ATTACHMENTS, ITEMS } from "@zotlit/item-query";
import type { QueryDataset } from "@zotlit/item-query";

import type { QueryDatasetId } from "./worker-protocol.ts";

export interface CliDataset {
  readonly dataset: QueryDataset;
  readonly title: string;
}

export const CLI_DATASETS: Readonly<Record<QueryDatasetId, CliDataset>> = {
  items: { dataset: ITEMS, title: "title" },
  attachments: { dataset: ATTACHMENTS, title: "title" },
  annotations: { dataset: ANNOTATIONS, title: "item.title" },
};
