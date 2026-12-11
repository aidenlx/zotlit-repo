import type { DocumentSource, ReaderStringKey } from "#/core/index.ts";

/**
 * What a source view keeps in its view state: what names the source to its
 * owner. It holds no address, no token and no bytes.
 */
export interface SavedSource {
  readonly owner: string;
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
 * with `changed` goes from `shown` to `resolving` again.
 */
export type SourcePhase =
  | { readonly kind: "waiting"; readonly saved: SavedSource }
  | { readonly kind: "resolving"; readonly saved: SavedSource }
  | {
      readonly kind: "refused";
      readonly saved: SavedSource;
      readonly message: string;
    }
  | {
      readonly kind: "shown";
      readonly source: DocumentSource;
      readonly stall: ReadStall | null;
    };

const STALLS: Readonly<Record<ReadStall, ReaderStringKey>> = {
  failed: "pdf_reader_source_failed",
  gone: "pdf_reader_source_gone",
  refused: "pdf_reader_source_read_refused",
  changed: "pdf_reader_source_changed",
};

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** The source that a view state names, when it names one in full. */
export function parseSavedSource(state: unknown): SavedSource | null {
  if (typeof state !== "object" || state === null) return null;
  const { source } = state as Record<string, unknown>;
  if (typeof source !== "object" || source === null) return null;
  const { owner, key, name } = source as Record<string, unknown>;
  return isText(owner) && isText(key) && isText(name)
    ? { owner, key, name }
    : null;
}

export function savedOf(source: DocumentSource): SavedSource | null {
  const { owner, key, name } = source;
  return owner === undefined ? null : { owner, key, name };
}

/** The text of a resolver's rejection when it is a `SourceRefusal`. */
export function refusalText(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const { reason, message } = error as Record<string, unknown>;
  return typeof reason === "string" && isText(message) ? message : null;
}

export interface SourceStatus {
  readonly phase: SourcePhase["kind"];
  readonly reason: ReadStall | null;
  readonly text:
    | { readonly key: ReaderStringKey }
    | { readonly message: string };
  readonly retry: boolean;
}

/** What the status element of a source view shows, if anything. */
export function sourceStatus(phase: SourcePhase | null): SourceStatus | null {
  switch (phase?.kind) {
    case "waiting":
      return {
        phase: "waiting",
        reason: null,
        text: { key: "pdf_reader_source_waiting" },
        retry: false,
      };
    case "refused":
      return {
        phase: "refused",
        reason: null,
        text: { message: phase.message },
        retry: true,
      };
    case "shown":
      return phase.stall === null
        ? null
        : {
            phase: "shown",
            reason: phase.stall,
            text: { key: STALLS[phase.stall] },
            retry: true,
          };
    default:
      return null;
  }
}
