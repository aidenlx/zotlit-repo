import type { Events } from "obsidian";

import type { ConnectRequest, RefuseReason } from "@zotlit/reader-api";
import { CONNECT_EVENT, READY_EVENT } from "@zotlit/reader-api";

export function refuseConnect(
  events: Events,
  outdated: RefuseReason["outdated"],
): void {
  events.on(CONNECT_EVENT, (...data: unknown[]) => {
    (data[0] as ConnectRequest).refuse({ outdated });
  });
  events.trigger(READY_EVENT);
}
