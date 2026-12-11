import { makeQueryJobRunner } from "@zotlit/query-views/worker/item-query/job.ts";
import { serveZoteroReadsReplica } from "@zotlit/zotero-reads/desktop/serve-replica.ts";
import { layerWebApiRequestPort } from "@zotlit/zotero-reads/worker/serve-web-api.ts";

serveZoteroReadsReplica(self, {
  httpClient: layerWebApiRequestPort,
  queryJobs: makeQueryJobRunner({ yieldToForeground: true, meter: {} }),
});
