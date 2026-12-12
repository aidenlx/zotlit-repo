import { Events } from "obsidian";

import type { ReaderApi } from "@zotlit/reader-api";
import { answerConnect } from "@zotlit/reader-api";

export function answeringReader(api: ReaderApi): Events {
  const events = new Events();
  answerConnect(events, new Map([[api.api.major, api]]));
  return events;
}
