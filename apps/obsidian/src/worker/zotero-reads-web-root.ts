import { makeQueryJobRunner } from "@zotlit/query-views/worker/item-query/job.ts";
import type { QueryMeter } from "@zotlit/query-views/worker/item-query/trace.ts";
import { serveZoteroReadsWeb } from "@zotlit/zotero-reads/worker/serve-web.ts";

const webQueryMeter: QueryMeter = {};

serveZoteroReadsWeb(self, {
  queryJobs: makeQueryJobRunner({
    yieldToForeground: true,
    meter: webQueryMeter,
  }),
});
