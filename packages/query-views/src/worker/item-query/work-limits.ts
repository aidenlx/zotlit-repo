import { workLimitFor } from "@zotlit/item-query";

export const DESKTOP_QUERY_WORK_LIMIT = workLimitFor(30_000);

/** A phone runs a query about 4 times slower than the Mac of `WORK_UNIT_NS`: an estimate, with no measurement on a phone. */
export const PHONE_QUERY_WORK_LIMIT = workLimitFor(30_000, 4);
