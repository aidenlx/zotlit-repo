import type {
  DocumentSource,
  RangedDocumentSource,
  ReaderHost,
  ReaderStringKey,
  WholeDocumentSource,
} from "#/core/index.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { SourceResolver } from "@zotlit/reader-api";

import { logNow } from "#/core/internal/log.ts";

/**
 * What a source view keeps in its view state: what names the source to its
 * owner, and the owner's name for the researcher. It holds no address, no
 * token and no bytes.
 */
export interface SavedSource {
  readonly owner: string;
  readonly ownerName?: string;
  readonly key: string;
  readonly name: string;
}

/**
 * Why the reads of a shown source wait. `failed`, `gone` and `refused`:
 * a read still failed after its one retry. `changed`: the source changed and
 * no resolver gives it again. The pages already drawn stay.
 */
export type ReadStall = "failed" | "gone" | "refused" | "changed";

/**
 * What a source view shows. A restore goes from `waiting` (no resolver of the
 * owner yet) through `resolving` to `shown` or `refused`; a read that fails
 * with `changed` goes from `shown` to `resolving` again. `unreadable`: the
 * saved state names a source in a shape the view cannot read.
 */
export type SourcePhase = Waiting | Resolving | Refused | Unreadable | Shown;

/** Where the reader opens a source: a new offer opens at its start. */
export interface SourceMount {
  readonly restored: boolean;
  readonly subpath: string | null;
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
}

const OFFERED: SourceMount = { restored: false, subpath: null };
const RESTORE: SourceMount = { restored: true, subpath: null };
const UNREADABLE: Unreadable = { kind: "unreadable" };

/** What a resolver's answer is once the view has read it. */
export type ResolverAnswer =
  | { readonly kind: "source"; readonly source: DocumentSource }
  | { readonly kind: "refused"; readonly message: string | null };

const STALLS: Readonly<Record<ReadStall, ReaderStringKey>> = {
  failed: "pdf_reader_source_failed",
  gone: "pdf_reader_source_gone",
  refused: "pdf_reader_source_read_refused",
  changed: "pdf_reader_source_changed",
};

/** The longest name, in characters, that a source view shows as its title. */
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

/** The source that a view state names, when it names one in full. */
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

/** Whether a view state names a source at all, read or not. */
export function namesSource(state: unknown): boolean {
  return fieldsOf(state)?.source !== undefined;
}

/**
 * Reads a source that another plugin gives: a source the view can show, with
 * `owner` as its owner when one is given and a name cut to `NAME_LIMIT`, or
 * null for any other value.
 */
export function parseSource(
  value: unknown,
  owner: string | null,
): DocumentSource | null {
  const fields = fieldsOf(value);
  if (!fields) return null;
  const { kind, key, name, size, read, watch } = fields;
  if (!isText(key) || typeof name !== "string" || typeof read !== "function")
    return null;
  const ownerOf = owner ?? fields.owner;
  const common = {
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

/** The reason and text of a resolver's rejection when it is a `SourceRefusal`. */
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

/**
 * Asks a resolver for the source of a saved source view. A resolver is code of
 * another plugin, so a throw, a rejection and an answer that is no source all
 * read as a refusal.
 */
export async function askResolver(
  resolver: SourceResolver,
  saved: SavedSource,
  asking: { readonly signal: AbortSignal } & SourceLog,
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
      await resolver.resolve(saved.key, asking.signal),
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

/**
 * What happens to a source view. `offered`: another plugin offered a source
 * to its leaf. `opened`: Obsidian gave it a view state with no offer. `here`
 * is where the reader stands when the event comes.
 */
export type SourceEvent =
  | { readonly kind: "offered"; readonly value: unknown }
  | { readonly kind: "opened"; readonly state: unknown }
  | { readonly kind: "resolver-added" }
  | { readonly kind: "answered"; readonly answer: ResolverAnswer }
  | { readonly kind: "stalled"; readonly stall: ReadStall | null }
  | { readonly kind: "changed"; readonly here: SourceMount }
  | { readonly kind: "retry"; readonly here: SourceMount }
  | { readonly kind: "closed" };

/**
 * What a source view does next. `show`: release the reader and mount the
 * source. `wait`: listen for the owner's resolver. `ask`: ask the resolver.
 * `end`: release the reader. `mark`: show a stall. `reread`: retry the
 * stalled reads. Every step but `show` and `stay` names the next phase.
 */
export type SourceStep =
  | { readonly kind: "stay" }
  | {
      readonly kind: "show";
      readonly source: DocumentSource;
      readonly mount: SourceMount;
    }
  | { readonly kind: "wait"; readonly phase: Waiting }
  | {
      readonly kind: "ask";
      readonly phase: Resolving;
      readonly resolver: SourceResolver;
    }
  | { readonly kind: "end"; readonly phase: Refused | Unreadable | null }
  | { readonly kind: "mark"; readonly phase: Shown }
  | { readonly kind: "reread"; readonly phase: Shown };

const STAY: SourceStep = { kind: "stay" };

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

/** The step a source view takes on an event in a phase. */
export function sourceStep(
  phase: SourcePhase | null,
  event: SourceEvent,
  resolverOf: (owner: string) => SourceResolver | null,
): SourceStep {
  switch (event.kind) {
    case "offered": {
      const source = parseSource(event.value, null);
      return source
        ? { kind: "show", source, mount: OFFERED }
        : { kind: "end", phase: UNREADABLE };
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
        ? { kind: "show", source: answer.source, mount: phase.mount }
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
    case "changed": {
      if (phase?.kind !== "shown") return STAY;
      const saved = savedOf(phase.source);
      const resolver = saved && resolverOf(saved.owner);
      return saved && resolver
        ? {
            kind: "ask",
            phase: { kind: "resolving", saved, mount: event.here },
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
      return saved ? restore(saved, event.here, resolverOf) : STAY;
    }
    case "closed":
      return { kind: "end", phase: null };
  }
}

/** The name a source view shows as its title, or null for the reader's own. */
export function sourceTitle(phase: SourcePhase | null): string | null {
  if (!phase || phase.kind === "unreadable") return null;
  return phase.kind === "shown" ? phase.source.name : phase.saved.name;
}

/** The source a source view keeps in its view state, if any. */
export function savedOfPhase(phase: SourcePhase | null): SavedSource | null {
  if (!phase || phase.kind === "unreadable") return null;
  return phase.kind === "shown" ? savedOf(phase.source) : phase.saved;
}

export interface SourceStatus {
  readonly phase: SourcePhase["kind"];
  readonly reason: ReadStall | null;
  readonly text:
    | {
        readonly key: ReaderStringKey;
        readonly vars?: Readonly<Record<string, string>>;
      }
    | { readonly message: string };
  readonly retry: boolean;
}

function named(
  saved: SavedSource,
  unnamed: ReaderStringKey,
  withName: ReaderStringKey,
): SourceStatus["text"] {
  return saved.ownerName === undefined
    ? { key: unnamed }
    : { key: withName, vars: { plugin: saved.ownerName } };
}

/**
 * The status of each phase. Only a shown source may have none, so every
 * other phase has something on screen.
 */
const STATUS: {
  readonly [K in SourcePhase["kind"]]: (
    phase: Extract<SourcePhase, { readonly kind: K }>,
  ) => K extends "shown" ? SourceStatus | null : SourceStatus;
} = {
  waiting: ({ saved }) => ({
    phase: "waiting",
    reason: null,
    text: named(
      saved,
      "pdf_reader_source_waiting",
      "pdf_reader_source_waiting_named",
    ),
    retry: false,
  }),
  resolving: ({ saved }) => ({
    phase: "resolving",
    reason: null,
    text: named(
      saved,
      "pdf_reader_source_resolving",
      "pdf_reader_source_resolving_named",
    ),
    retry: false,
  }),
  refused: ({ message }) => ({
    phase: "refused",
    reason: null,
    text: message === null ? { key: "pdf_reader_source_refused" } : { message },
    retry: true,
  }),
  unreadable: () => ({
    phase: "unreadable",
    reason: null,
    text: { key: "pdf_reader_source_refused" },
    retry: false,
  }),
  shown: ({ source, stall }) =>
    stall === null
      ? null
      : {
          phase: "shown",
          reason: stall,
          text: { key: STALLS[stall] },
          retry: stall !== "changed" || source.owner !== undefined,
        },
};

/** What the status element of a source view shows, if anything. */
export function sourceStatus(phase: SourcePhase | null): SourceStatus | null {
  if (phase === null) return null;
  const status = STATUS[phase.kind] as (
    phase: SourcePhase,
  ) => SourceStatus | null;
  return status(phase);
}
