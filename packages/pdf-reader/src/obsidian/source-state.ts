import type {
  DocumentSource,
  RangedDocumentSource,
  ReaderStringKey,
  WholeDocumentSource,
} from "#/core/index.ts";

import type { SourceResolver } from "@zotlit/reader-api";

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
export type SourcePhase =
  | { readonly kind: "waiting"; readonly saved: SavedSource }
  | { readonly kind: "resolving"; readonly saved: SavedSource }
  | {
      readonly kind: "refused";
      readonly saved: SavedSource;
      readonly message: string | null;
    }
  | { readonly kind: "unreadable" }
  | {
      readonly kind: "shown";
      readonly source: DocumentSource;
      readonly stall: ReadStall | null;
    };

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

/** The source that a view state names, when it names one in full. */
export function parseSavedSource(state: unknown): SavedSource | null {
  const source = fieldsOf(fieldsOf(state)?.source);
  if (!source) return null;
  const { owner, ownerName, key, name } = source;
  if (!isText(owner) || !isText(key) || !isText(name)) return null;
  return {
    owner,
    ...(isText(ownerName) ? { ownerName: bounded(ownerName) } : {}),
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

/** The text of a resolver's rejection when it is a `SourceRefusal`. */
function refusalText(error: unknown): string | null {
  const fields = fieldsOf(error);
  if (!fields) return null;
  const { reason, message } = fields;
  return typeof reason === "string" && isText(message) ? message : null;
}

/**
 * Asks a resolver for the source of a saved source view. A resolver is code of
 * another plugin, so a throw, a rejection and an answer that is no source all
 * read as a refusal.
 */
export async function askResolver(
  resolver: SourceResolver,
  saved: SavedSource,
  signal: AbortSignal,
): Promise<ResolverAnswer> {
  try {
    const source = parseSource(
      await resolver.resolve(saved.key, signal),
      saved.owner,
    );
    return source
      ? { kind: "source", source }
      : { kind: "refused", message: null };
  } catch (error) {
    return { kind: "refused", message: refusalText(error) };
  }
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
