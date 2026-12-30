import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";

import { cloneMethod } from "@zotlit/obsidian-desktop/clone-file.ts";
import { queryJobRunner } from "@zotlit/query-views/desktop/item-query/job.ts";
import { layerLocalItemSearch } from "@zotlit/zotero-reads/desktop/local-search.ts";
import { layerPdfTexts } from "@zotlit/zotero-reads/desktop/pdf-texts.ts";
import { snapshotVerifier } from "@zotlit/zotero-reads/desktop/snapshot-integrity.ts";
import { snapshotRevision } from "@zotlit/zotero-reads/desktop/snapshot-revision.ts";
import { layerSource } from "@zotlit/zotero-reads/desktop/source.ts";
import { serveZoteroReads } from "@zotlit/zotero-reads/worker/serve.ts";

const verifySnapshot = snapshotVerifier(self.location.href);

serveZoteroReads(self, {
  connection: ({ config, snapshotOwner, deferOpen, nativeAddon }) =>
    layerSource({
      initial: config,
      deferOpen,
      snapshotOwner,
      clone: cloneMethod(nativeAddon),
      ports: { verifySnapshot },
    }),
  handlers: {
    queryJobs: queryJobRunner,
    snapshotRevision,
  },
  fileSystem: NodeFileSystem.layer,
  itemSearch: layerLocalItemSearch,
  pdfTexts: layerPdfTexts,
});
