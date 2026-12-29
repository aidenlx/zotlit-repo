import type { UnsentStatus } from "#core/unsent-annotation/delivery.ts";

import type { AnnotationPosition } from "@zotlit/db";
import type { LocalApiFailure } from "@zotlit/plugin-services/core/zotero-local-api/wire.ts";

import type { LockReason } from "./lock.ts";

export type WriteFailure =
  | LocalApiFailure
  | { kind: "db-source" }
  | { kind: "unknown-annotation" }
  | { kind: "position-too-large" }
  | { kind: "not-stored" }
  | { kind: "locked"; reason: LockReason };

export const TEXT_FIELDS = ["comment", "text"] as const;

export type TextField = (typeof TEXT_FIELDS)[number];

export interface CreatePosition {
  pageIndex: number;
  rects: readonly (readonly number[])[];
  nextPageRects?: readonly (readonly number[])[];
}

export interface InkPosition {
  pageIndex: number;
  width: number;
  paths: readonly (readonly number[])[];
}

export interface TextPosition {
  pageIndex: number;
  fontSize: number;
  rotation: number;
  rects: readonly (readonly number[])[];
}

export type WritablePosition = CreatePosition | InkPosition | TextPosition;

export type GeometryInput = "pointer" | "keyboard";

export interface GeometryEdit {
  position: WritablePosition;
  sortIndex: string;
  text?: string;
}

export type ConflictedWrite = "color" | "delete" | "geometry" | TextField;

export interface AnnotationValue {
  color: string | null;
  comment: string | null;
  text: string | null;
  pageLabel: string | null;
  position: AnnotationPosition;
  tags: readonly string[];
}

export type WriteConflict =
  | {
      write: "color" | TextField;
      attempted: string | null;
      fresh: string | null;
    }
  | {
      write: "delete";
      attempted: null;
      fresh: AnnotationValue | null;
    }
  | {
      write: "geometry";
      attempted: GeometryEdit;
      input: GeometryInput;
      fresh: { position: AnnotationPosition; text: string | null };
    };

export type PendingWrite = ConflictedWrite | "create" | "tags";

export type MutationState =
  | { kind: "idle" }
  | { kind: "pending"; write: PendingWrite; session?: true }
  | { kind: "conflict"; conflict: WriteConflict }
  | { kind: "failed"; failure: WriteFailure };

export type TextFieldDraftState =
  | { kind: "editing" }
  | { kind: "pending" }
  | { kind: "conflict"; fresh: string }
  | { kind: "failed"; failure: WriteFailure };

export interface TextFieldDraft {
  annotationKey: string;
  attachmentKey: string;
  serverID: string;
  baseline: string;
  text: string;
  state: TextFieldDraftState;
  manualSave?: boolean;
}

export type TagDraftState =
  | { kind: "editing" }
  | { kind: "pending" }
  | { kind: "failed"; failure: WriteFailure };

export interface TagDraft {
  annotationKey: string;
  attachmentKey: string;
  serverID: string;
  baseline: readonly string[];
  names: readonly string[];
  state: TagDraftState;
  manualSave?: boolean;
  held?: boolean;
}

export type ClosedEdit =
  | { kind: "saved" }
  | { kind: "waiting"; text: string; status: UnsentStatus }
  | { kind: "not-kept"; text: string; reason: WriteFailure };

export interface AnnotationState {
  mutation: MutationState;
  /**
   * `null`: nothing waits. The local Zotero source gives only
   * `deleted-in-zotero`.
   */
  unsent: UnsentStatus | null;
  textDrafts: Readonly<Record<TextField, TextFieldDraft | null>>;
  tagDraft: TagDraft | null;
  hidden: boolean;
  gone: boolean;
}
