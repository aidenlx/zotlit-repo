import type {
  DocumentSource,
  RangedDocumentSource,
  ReaderHost,
  ReaderPlace,
  ReaderStringKey,
  WholeDocumentSource,
} from "#/core/index.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { SourceResolver } from "@zotlit/reader-api";

import { logNow } from "#/core/internal/log.ts";

export interface SavedSource {
  readonly owner: string;
  readonly ownerName?: string;
  readonly key: string;
  readonly name: string;
}

export type ReadStall = "failed" | "gone" | "refused" | "changed" | "stalled";

export type SourcePhase = Waiting | Resolving | Refused | Unreadable | Shown;

export interface SourceProgress {
  readonly from: string | null;
  readonly received: number;
  readonly total: number | null;
  readonly held?: number;
}

export interface SourceMount {
  readonly restored: boolean;
  readonly subpath: string | null;
  readonly place?: ReaderPlace | null;
}

interface Waiting {
  readonly kind: "waiting";
  readonly saved: SavedSource;
  readonly mount: SourceMount;
}

interface Resolving {
  readonly kind: "resolving";
  readonly saved: SavedSource;
  readonly mount: SourceMount;
  readonly progress?: SourceProgress;
}

interface Refused {
  readonly kind: "refused";
  readonly saved: SavedSource;
  readonly message: string | null;
}

interface Unreadable {
  readonly kind: "unreadable";
}

interface Shown {
  readonly kind: "shown";
  readonly source: DocumentSource;
  readonly stall: ReadStall | null;
  readonly from: string | null;
  readonly beforeFirstPage?: FirstPageLoad;
}

export type FirstPageLoad =
  | {
      readonly reads: "network";
      readonly from: string;
      readonly received: number;
      readonly reported?: number;
    }
  | {
      readonly reads: "device";
      readonly received: number;
      readonly reported?: number;
      readonly arrived: Arrived | null;
    };

interface Arrived extends SourceProgress {
  readonly from: string;
}

const RESTORE: SourceMount = { restored: true, subpath: null };
const UNREADABLE: Unreadable = { kind: "unreadable" };

export type ResolverAnswer =
  | { readonly kind: "source"; readonly source: DocumentSource }
  | { readonly kind: "refused"; readonly message: string | null };

const STALLS: Readonly<Record<ReadStall, ReaderStringKey>> = {
  failed: "pdf_reader_source_failed",
  gone: "pdf_reader_source_gone",
  refused: "pdf_reader_source_read_refused",
  changed: "pdf_reader_source_changed",
  stalled: "pdf_reader_source_stalled",
};

export const NAME_LIMIT = 255;

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function bounded(text: string): string {
  const characters = Array.from(text);
  return characters.length <= NAME_LIMIT
    ? text
    : `${characters.slice(0, NAME_LIMIT - 1).join("")}…`;
}

function fieldsOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

export function progressOf(value: unknown): SourceProgress {
  const fields = fieldsOf(value);
  const held = countOf(fields?.held);
  return {
    from: isText(fields?.from) ? bounded(fields.from) : null,
    received: countOf(fields?.received) ?? 0,
    total: countOf(fields?.total),
    ...(held !== null && { held }),
  };
}

const decodeSavedState = Schema.decodeUnknownOption(
  Schema.Struct({
    source: Schema.Struct({
      owner: Schema.NonEmptyString,
      ownerName: Schema.optionalKey(
        Schema.NonEmptyString.pipe(
          Schema.catchDecoding(() => Effect.succeedNone),
        ),
      ),
      key: Schema.NonEmptyString,
      name: Schema.NonEmptyString,
    }),
  }),
);

export function parseSavedSource(state: unknown): SavedSource | null {
  const saved = Option.getOrNull(decodeSavedState(state));
  if (!saved) return null;
  const { owner, ownerName, key, name } = saved.source;
  return {
    owner,
    ...(ownerName === undefined ? {} : { ownerName: bounded(ownerName) }),
    key,
    name: bounded(name),
  };
}

export function namesSource(state: unknown): boolean {
  return fieldsOf(state)?.source !== undefined;
}

export function parseSource(
  value: unknown,
  owner: string | null,
): DocumentSource | null {
  const fields = fieldsOf(value);
  if (!fields) return null;
  const { kind, key, name, size, read, watch, onInvalidated } = fields;
  if (!isText(key) || typeof name !== "string" || typeof read !== "function")
    return null;
  const ownerOf = owner ?? fields.owner;
  const common = {
    ...(typeof onInvalidated === "function" && {
      onInvalidated: (onFileRejected: () => void) =>
        onInvalidated.call(value, onFileRejected) as () => void,
    }),
    key,
    name: bounded(name),
    ...(isText(ownerOf) ? { owner: ownerOf } : {}),
    ...(isText(fields.ownerName)
      ? { ownerName: bounded(fields.ownerName) }
      : {}),
  };
  if (kind === "ranged") {
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0)
      return null;
    return {
      kind: "ranged",
      ...common,
      size,
      read: (offset, length, signal) =>
        read.call(value, offset, length, signal) as Promise<Uint8Array>,
    } satisfies RangedDocumentSource;
  }
  if (kind !== undefined && kind !== "whole") return null;
  return {
    kind: "whole",
    ...common,
    read: (signal) => read.call(value, signal) as Promise<Uint8Array>,
    ...(typeof watch === "function"
      ? {
          watch: (onChange: () => void) =>
            watch.call(value, onChange) as () => void,
        }
      : {}),
  } satisfies WholeDocumentSource;
}

export function savedOf(source: DocumentSource): SavedSource | null {
  const { owner, ownerName, key, name } = source;
  if (owner === undefined) return null;
  return {
    owner,
    ...(ownerName === undefined ? {} : { ownerName }),
    key,
    name,
  };
}

export type SourceLog = Pick<ReaderHost, "log">;

export function logSource(
  host: SourceLog,
  message: string,
  fields: Readonly<Record<string, unknown>>,
): void {
  logNow(
    host,
    "source",
    Effect.logDebug(message).pipe(Effect.annotateLogs(fields)),
  );
}

export function loadTrace(
  host: SourceLog,
  now: () => number = () => performance.now(),
): (event: SourceEvent, phase: SourcePhase | null) => void {
  let openedAt: number | null = null;
  let loggedAt = 0;
  let received = 0;
  return (event, phase) => {
    if (
      event.kind === "pending" ||
      (event.kind === "retry" && phase?.kind === "refused")
    ) {
      openedAt = now();
      loggedAt = 0;
      received = 0;
    }
    if (openedAt === null) return;
    const ms = now() - openedAt;
    const line = (
      message: string,
      fields: Readonly<Record<string, unknown>> = {},
    ) =>
      logNow(
        host,
        "source",
        Effect.logInfo(message).pipe(Effect.annotateLogs({ ms, ...fields })),
      );
    switch (event.kind) {
      case "pending":
        return line("A source view opened before its file");
      case "retry":
        return line("A source view asked for its file again");
      case "answered":
        received = 0;
        return line("The owner answered a source view", {
          answer: event.answer.kind,
        });
      case "drawn":
        openedAt = null;
        return line("A source view drew its first page", { received });
      case "closed":
        openedAt = null;
        return line("A source view closed before its first page", {
          received,
        });
      case "progress":
        received = event.progress.received;
        break;
      case "received":
        received += event.bytes;
        break;
      default:
        return;
    }
    if (ms - loggedAt < 1000) return;
    loggedAt = ms;
    line("A source view is loading its file", {
      received,
      ...(event.kind === "progress"
        ? { total: event.progress.total, from: event.progress.from }
        : {}),
    });
  };
}

function refusalOf(error: unknown): {
  readonly reason: string | null;
  readonly message: string | null;
} {
  const fields = fieldsOf(error);
  const reason = typeof fields?.reason === "string" ? fields.reason : null;
  const message = fields?.message;
  return {
    reason,
    message: reason !== null && isText(message) ? message : null,
  };
}

export async function askResolver(
  resolver: SourceResolver,
  saved: SavedSource,
  asking: {
    readonly signal: AbortSignal;
    readonly progress?: (progress: SourceProgress) => void;
  } & SourceLog,
): Promise<ResolverAnswer> {
  const refused = (
    message: string | null,
    fields: { readonly reason: string | null; readonly error: string | null },
  ): ResolverAnswer => {
    logSource(asking, "The resolver gave no source", {
      owner: saved.owner,
      ...fields,
    });
    return { kind: "refused", message };
  };
  try {
    const source = parseSource(
      await resolver.resolve(saved.key, asking.signal, (progress) =>
        asking.progress?.(progressOf(progress)),
      ),
      saved.owner,
    );
    return source
      ? { kind: "source", source }
      : refused(null, { reason: "no-source", error: null });
  } catch (error) {
    const { reason, message } = refusalOf(error);
    return refused(message, {
      reason,
      error: error instanceof Error ? error.name : typeof error,
    });
  }
}

export type SourceEvent =
  | {
      readonly kind: "offered";
      readonly value: unknown;
      readonly subpath: string | null;
    }
  | {
      readonly kind: "pending";
      readonly saved: SavedSource;
      readonly subpath: string | null;
    }
  | { readonly kind: "progress"; readonly progress: SourceProgress }
  | { readonly kind: "received"; readonly bytes: number }
  | { readonly kind: "drawn" }
  | { readonly kind: "opened"; readonly state: unknown }
  | { readonly kind: "resolver-added" }
  | { readonly kind: "answered"; readonly answer: ResolverAnswer }
  | { readonly kind: "stalled"; readonly stall: ReadStall | null }
  | { readonly kind: "corrupt"; readonly message: string }
  | { readonly kind: "changed"; readonly reopenAt: SourceMount }
  | { readonly kind: "retry"; readonly reopenAt: SourceMount }
  | {
      readonly kind: "aimed";
      readonly subpath: string;
      readonly place: ReaderPlace | null;
    }
  | { readonly kind: "closed" };

export type SourceStep =
  | { readonly kind: "stay" }
  | {
      readonly kind: "show";
      readonly source: DocumentSource;
      readonly mount: SourceMount;
      readonly load: FirstPageLoad;
    }
  | { readonly kind: "wait"; readonly phase: Waiting }
  | {
      readonly kind: "ask";
      readonly phase: Resolving;
      readonly resolver: SourceResolver;
    }
  | { readonly kind: "end"; readonly phase: Refused | Unreadable | null }
  | { readonly kind: "mark"; readonly phase: Waiting | Resolving | Shown }
  | { readonly kind: "reread"; readonly phase: Shown };

const STAY: SourceStep = { kind: "stay" };

const ON_DEVICE: FirstPageLoad = {
  reads: "device",
  received: 0,
  arrived: null,
};

function firstPageLoad(
  source: DocumentSource,
  progress: SourceProgress | undefined,
): FirstPageLoad {
  if (!progress || progress.from === null) return ON_DEVICE;
  const { from, received, total } = progress;
  return source.kind === "ranged" && (total === null || received < total)
    ? { reads: "network", from, received: 0 }
    : { reads: "device", received: 0, arrived: { from, received, total } };
}

export function shownPhase(
  source: DocumentSource,
  beforeFirstPage: FirstPageLoad,
): Shown {
  return {
    kind: "shown",
    source,
    stall: null,
    from:
      beforeFirstPage.reads === "network"
        ? beforeFirstPage.from
        : (beforeFirstPage.arrived?.from ?? null),
    beforeFirstPage,
  };
}

function restore(
  saved: SavedSource,
  mount: SourceMount,
  resolverOf: (owner: string) => SourceResolver | null,
): SourceStep {
  const resolver = resolverOf(saved.owner);
  return resolver
    ? { kind: "ask", phase: { kind: "resolving", saved, mount }, resolver }
    : { kind: "wait", phase: { kind: "waiting", saved, mount } };
}

export function sourceStep(
  phase: SourcePhase | null,
  event: SourceEvent,
  resolverOf: (owner: string) => SourceResolver | null,
): SourceStep {
  switch (event.kind) {
    case "offered": {
      const source = parseSource(event.value, null);
      return source
        ? {
            kind: "show",
            source,
            mount: { restored: false, subpath: event.subpath },
            load: ON_DEVICE,
          }
        : { kind: "end", phase: UNREADABLE };
    }
    case "pending":
      return restore(
        event.saved,
        { restored: false, subpath: event.subpath },
        resolverOf,
      );
    case "progress": {
      if (phase?.kind === "resolving")
        return { kind: "mark", phase: { ...phase, progress: event.progress } };
      if (phase?.kind !== "shown") return STAY;
      const { beforeFirstPage } = phase;
      const { held } = event.progress;
      return {
        kind: "mark",
        phase: {
          ...phase,
          from: event.progress.from ?? phase.from,
          ...(beforeFirstPage &&
            held !== undefined && {
              beforeFirstPage: { ...beforeFirstPage, reported: held },
            }),
        },
      };
    }
    case "received":
      return phase?.kind === "shown" && phase.beforeFirstPage
        ? {
            kind: "mark",
            phase: {
              ...phase,
              beforeFirstPage: {
                ...phase.beforeFirstPage,
                received: phase.beforeFirstPage.received + event.bytes,
              },
            },
          }
        : STAY;
    case "drawn": {
      if (phase?.kind !== "shown" || !phase.beforeFirstPage) return STAY;
      const { beforeFirstPage: _, ...drawn } = phase;
      return { kind: "mark", phase: drawn };
    }
    case "opened": {
      if (phase) return STAY;
      const saved = parseSavedSource(event.state);
      if (saved) return restore(saved, RESTORE, resolverOf);
      return namesSource(event.state)
        ? { kind: "end", phase: UNREADABLE }
        : STAY;
    }
    case "resolver-added": {
      if (phase?.kind !== "waiting") return STAY;
      const resolver = resolverOf(phase.saved.owner);
      return resolver
        ? { kind: "ask", phase: { ...phase, kind: "resolving" }, resolver }
        : STAY;
    }
    case "answered": {
      if (phase?.kind !== "resolving") return STAY;
      const { answer } = event;
      return answer.kind === "source"
        ? {
            kind: "show",
            source: answer.source,
            mount: phase.mount,
            load: firstPageLoad(answer.source, phase.progress),
          }
        : {
            kind: "end",
            phase: {
              kind: "refused",
              saved: phase.saved,
              message: answer.message,
            },
          };
    }
    case "stalled":
      return phase?.kind === "shown"
        ? { kind: "mark", phase: { ...phase, stall: event.stall } }
        : STAY;
    case "corrupt": {
      if (phase?.kind !== "shown") return STAY;
      const saved = savedOf(phase.source);
      return {
        kind: "end",
        phase: saved
          ? { kind: "refused", saved, message: event.message }
          : UNREADABLE,
      };
    }
    case "changed": {
      if (phase?.kind !== "shown") return STAY;
      const saved = savedOf(phase.source);
      const resolver = saved && resolverOf(saved.owner);
      return saved && resolver
        ? {
            kind: "ask",
            phase: { kind: "resolving", saved, mount: event.reopenAt },
            resolver,
          }
        : { kind: "mark", phase: { ...phase, stall: "changed" } };
    }
    case "retry": {
      if (phase?.kind === "refused")
        return restore(phase.saved, RESTORE, resolverOf);
      if (phase?.kind !== "shown" || phase.stall === null) return STAY;
      if (phase.stall !== "changed")
        return { kind: "reread", phase: { ...phase, stall: null } };
      const saved = savedOf(phase.source);
      return saved ? restore(saved, event.reopenAt, resolverOf) : STAY;
    }
    case "aimed":
      return phase?.kind === "waiting" || phase?.kind === "resolving"
        ? {
            kind: "mark",
            phase: {
              ...phase,
              mount: {
                ...phase.mount,
                subpath: event.subpath,
                place: event.place,
              },
            },
          }
        : STAY;
    case "closed":
      return { kind: "end", phase: null };
  }
}

function sourceNamedBy(
  event: SourceEvent,
): { readonly owner: string | null; readonly key: string } | null {
  switch (event.kind) {
    case "offered": {
      const source = parseSource(event.value, null);
      return source && { owner: source.owner ?? null, key: source.key };
    }
    case "pending":
      return event.saved;
    case "opened":
      return parseSavedSource(event.state);
    default:
      return null;
  }
}

function sourceShownBy(
  phase: SourcePhase,
): { readonly owner: string | null; readonly key: string } | null {
  if (phase.kind === "unreadable") return null;
  if (phase.kind !== "shown") return phase.saved;
  return { owner: phase.source.owner ?? null, key: phase.source.key };
}

export function switchesSource(
  phase: SourcePhase | null,
  event: SourceEvent,
): boolean {
  const next = sourceNamedBy(event);
  if (phase === null || next === null) return false;
  const now = sourceShownBy(phase);
  return now?.owner !== next.owner || now.key !== next.key;
}

export function sourceTitle(phase: SourcePhase | null): string | null {
  if (!phase || phase.kind === "unreadable") return null;
  return phase.kind === "shown" ? phase.source.name : phase.saved.name;
}

export function savedOfPhase(phase: SourcePhase | null): SavedSource | null {
  if (!phase || phase.kind === "unreadable") return null;
  return phase.kind === "shown" ? savedOf(phase.source) : phase.saved;
}

type StatusText =
  | {
      readonly key: ReaderStringKey;
      readonly vars?: Readonly<Record<string, string>>;
    }
  | { readonly message: string };

export interface SourceStatus {
  readonly phase: SourcePhase["kind"];
  readonly reason: ReadStall | null;
  readonly text: StatusText;
  readonly detail: StatusText | null;
  readonly retry: boolean;
  readonly stop: boolean;
}

const MEGABYTE = 1_000_000;

export function formatBytes(bytes: number, moving = false): string {
  if (bytes < MEGABYTE)
    return `${Math.max(1, Math.round(bytes / 1000)).toString()}\u00A0KB`;
  const places = moving && bytes < 100 * MEGABYTE ? 2 : 1;
  return `${(bytes / MEGABYTE).toFixed(places)}\u00A0MB`;
}

function loadingFrom(from: string | null): StatusText {
  return from === null
    ? { key: "pdf_reader_source_loading" }
    : { key: "pdf_reader_source_loading_from", vars: { source: from } };
}

function connecting(from: string): StatusText {
  return { key: "pdf_reader_source_connecting", vars: { source: from } };
}

function progressText({ from, received, total }: SourceProgress): StatusText {
  if (from === null || received > 0) return loadingFrom(from);
  return total !== null && total > 0
    ? {
        key: "pdf_reader_source_downloading",
        vars: { source: from, size: formatBytes(total) },
      }
    : connecting(from);
}

function firstPageText(load: FirstPageLoad): {
  readonly text: StatusText;
  readonly detail: StatusText | null;
} {
  const received = load.reported ?? load.received;
  if (load.reads === "network")
    return received === 0
      ? { text: connecting(load.from), detail: null }
      : { text: loadingFrom(load.from), detail: receivedText({ received }) };
  return load.arrived === null
    ? { text: loadingFrom(null), detail: receivedText({ received }) }
    : {
        text: loadingFrom(load.arrived.from),
        detail: receivedText(load.arrived),
      };
}

function receivedText({
  received,
  total = null,
}: {
  readonly received: number;
  readonly total?: number | null;
}): StatusText | null {
  if (received === 0) return null;
  return total !== null && total > 0
    ? {
        key: "pdf_reader_source_received_of",
        vars: {
          received: formatBytes(received, true),
          total: formatBytes(total, true),
        },
      }
    : {
        key: "pdf_reader_source_received",
        vars: { received: formatBytes(received, true) },
      };
}

const STATUS: {
  readonly [K in SourcePhase["kind"]]: (
    phase: Extract<SourcePhase, { readonly kind: K }>,
  ) => K extends "shown" ? SourceStatus | null : SourceStatus;
} = {
  waiting: ({ saved }) => ({
    phase: "waiting",
    reason: null,
    text:
      saved.ownerName === undefined
        ? { key: "pdf_reader_source_waiting" }
        : {
            key: "pdf_reader_source_waiting_named",
            vars: { plugin: saved.ownerName },
          },
    detail: null,
    retry: false,
    stop: false,
  }),
  resolving: ({ progress }) => ({
    phase: "resolving",
    reason: null,
    text: progress
      ? progressText(progress)
      : { key: "pdf_reader_source_resolving" },
    detail: progress ? receivedText(progress) : null,
    retry: false,
    stop: true,
  }),
  refused: ({ message }) => ({
    phase: "refused",
    reason: null,
    text: message === null ? { key: "pdf_reader_source_refused" } : { message },
    detail: null,
    retry: true,
    stop: false,
  }),
  unreadable: () => ({
    phase: "unreadable",
    reason: null,
    text: { key: "pdf_reader_source_refused" },
    detail: null,
    retry: false,
    stop: false,
  }),
  shown: ({ source, stall, from, beforeFirstPage }) => {
    if (stall !== null)
      return {
        phase: "shown",
        reason: stall,
        text:
          stall === "stalled" && from !== null
            ? { key: "pdf_reader_source_stalled_from", vars: { source: from } }
            : { key: STALLS[stall] },
        detail: null,
        retry: stall !== "changed" || source.owner !== undefined,
        stop: false,
      };
    if (!beforeFirstPage) return null;
    return {
      phase: "shown",
      reason: null,
      ...firstPageText(beforeFirstPage),
      retry: false,
      stop: true,
    };
  },
};

export function sourceStatus(phase: SourcePhase | null): SourceStatus | null {
  if (phase === null) return null;
  const status = STATUS[phase.kind] as (
    phase: SourcePhase,
  ) => SourceStatus | null;
  return status(phase);
}
