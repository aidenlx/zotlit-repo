import { makeQueryJobRunner } from "@zotlit/query-views/worker/item-query/job.ts";
import type { QueryMeter } from "@zotlit/query-views/worker/item-query/trace.ts";
import { layerWebApiRequestPort } from "@zotlit/zotero-reads/worker/serve-web-api.ts";
import { serveZoteroReadsWeb } from "@zotlit/zotero-reads/worker/serve-web.ts";

const webQueryMeter: QueryMeter = {};

serveZoteroReadsWeb(self, {
  httpClient: layerWebApiRequestPort,
  queryJobs: makeQueryJobRunner({
    yieldToForeground: true,
    meter: webQueryMeter,
  }),
});
