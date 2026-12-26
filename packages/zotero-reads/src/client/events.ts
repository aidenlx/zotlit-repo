import type { Stream as StreamType } from "effect";
import { Stream } from "effect";

import { filterTag } from "@zotlit/plugin-kernel/effect-stream.ts";

import type { ZoteroReads, ZoteroReadsEvent } from "./service.ts";

type EventsSource = Pick<ZoteroReads["Service"], "events">;
type EventOf<Tag extends ZoteroReadsEvent["_tag"]> = Extract<
  ZoteroReadsEvent,
  { _tag: Tag }
>;

const byTag = <Tag extends ZoteroReadsEvent["_tag"]>(
  source: EventsSource,
  tag: Tag,
) => filterTag(source.events, tag);

export function refreshRequested(
  source: EventsSource,
): StreamType.Stream<void> {
  return byTag(source, "refresh-requested").pipe(Stream.map(() => undefined));
}

export function changed(source: EventsSource): StreamType.Stream<void> {
  return byTag(source, "changed").pipe(Stream.map(() => undefined));
}

export function degraded(
  source: EventsSource,
): StreamType.Stream<EventOf<"degraded">["error"]> {
  return byTag(source, "degraded").pipe(Stream.map((event) => event.error));
}

export function refreshFailed(
  source: EventsSource,
): StreamType.Stream<EventOf<"refresh-failed">["error"]> {
  return byTag(source, "refresh-failed").pipe(
    Stream.map((event) => event.error),
  );
}

export function refreshing(source: EventsSource): StreamType.Stream<boolean> {
  return byTag(source, "refreshing").pipe(Stream.map((event) => event.active));
}

export function citationsStateChanged(
  source: EventsSource,
): StreamType.Stream<void> {
  return byTag(source, "citations-state-changed").pipe(
    Stream.map(() => undefined),
  );
}

export function pdfFileChanged(source: EventsSource): StreamType.Stream<void> {
  return byTag(source, "pdf-file-changed").pipe(Stream.map(() => undefined));
}

export function searchIndex(
  source: EventsSource,
): StreamType.Stream<EventOf<"search-index">["state"]> {
  return byTag(source, "search-index").pipe(Stream.map((event) => event.state));
}
