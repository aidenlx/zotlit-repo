import { makeQueryJobRunner } from "@zotlit/query-views/worker/item-query/job.ts";
import { DESKTOP_QUERY_WORK_LIMIT } from "@zotlit/query-views/worker/item-query/work-limits.ts";
import { serveZoteroReadsReplica } from "@zotlit/zotero-reads/desktop/serve-replica.ts";

serveZoteroReadsReplica(self, {
  queryJobs: makeQueryJobRunner({
    yieldToForeground: true,
    meter: {},
    workLimit: DESKTOP_QUERY_WORK_LIMIT,
  }),
});
