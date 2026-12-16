import { makeQueryJobRunner } from "@zotlit/query-views/worker/item-query/job.ts";
import type { QueryMeter } from "@zotlit/query-views/worker/item-query/trace.ts";
import { PHONE_QUERY_WORK_LIMIT } from "@zotlit/query-views/worker/item-query/work-limits.ts";
import { serveZoteroReadsWeb } from "@zotlit/zotero-reads/worker/serve-web.ts";

const webQueryMeter: QueryMeter = {};

serveZoteroReadsWeb(self, {
  queryJobs: makeQueryJobRunner({
    yieldToForeground: true,
    meter: webQueryMeter,
    workLimit: PHONE_QUERY_WORK_LIMIT,
  }),
});
