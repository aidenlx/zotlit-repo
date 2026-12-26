import type { Inlines } from "#core/pandoc/ast.ts";
import type {
  AmbiguousCitationBlock,
  CitationEntryBlock,
  CitationPopoverBlock,
  UnresolvedCitationBlock,
} from "#obsidian/citation-popover/blocks.ts";
import type { NoteProfileFailure } from "#obsidian/pandoc/document-presentation.ts";
import type { IconName } from "obsidian";
import type { MouseEvent, ReactNode } from "react";

import { Button } from "@zotlit/obsidian-kit/components/obsidian/button.tsx";
import { IconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import { cn, lazyClasses, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { unreadableLibraryText } from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";

import type { CitationPopoverActions } from "./actions.ts";
import { PopoverStatus } from "./status.tsx";

import { AmbiguousCandidates } from "#obsidian/citation-index/ambiguous-candidates.tsx";
import {
  noteProfileFailureText,
  profileSwitchPath,
} from "#obsidian/pandoc/document-presentation.ts";
import { InlineContent } from "#obsidian/pandoc/inline-content.tsx";

export interface CitationPopoverContentProps {
  blocks: readonly CitationPopoverBlock[];
  note?: Inlines;
  profileFailure?: NoteProfileFailure;
  actions: CitationPopoverActions;
  pending?: boolean;
  unavailable?: "database" | "item";
  pack?: PackBinaryRefusal | undefined;
}

export function CitationPopoverContent({
  blocks,
  note,
  profileFailure,
  actions,
  pending = false,
  unavailable,
  pack,
}: CitationPopoverContentProps) {
  if (unavailable) {
    return (
      <PopoverStatus className={cn(blockClass(), "zt:text-destructive")}>
        {unavailable === "database"
          ? unreadableLibraryText(
              pack,
              m.citation_popover_database_unavailable(),
            )
          : m.citation_popover_item_unavailable()}
      </PopoverStatus>
    );
  }
  return (
    <>
      {profileFailure && (
        <ProfileFailure failure={profileFailure} actions={actions} />
      )}
      {note !== undefined && note.length > 0 ? (
        <NoteCitation
          note={note}
          blocks={blocks}
          actions={actions}
          pending={pending}
        />
      ) : (
        <EntryStack blocks={blocks} actions={actions} pending={pending} />
      )}
    </>
  );
}

function ProfileFailure({
  failure,
  actions,
}: {
  failure: NoteProfileFailure;
  actions: CitationPopoverActions;
}) {
  const note = profileSwitchPath(failure);
  return (
    <div
      className={cn(blockClass(), "zt:text-destructive")}
      data-citation-popover-profile-error
    >
      {noteProfileFailureText(failure)}
      {note !== undefined && (
        <Button
          data-profile-recovery
          onClick={() => {
            actions.onDone();
            actions.onSwitchProfile(note);
          }}
        >
          {m.profile_switch_recovery()}
        </Button>
      )}
    </div>
  );
}

function EntryStack({
  blocks,
  actions,
  pending,
}: {
  blocks: readonly CitationPopoverBlock[];
  actions: CitationPopoverActions;
  pending: boolean;
}) {
  return (
    <>
      {blocks.map((block, index) => (
        <div
          key={`${block.citekey}-${index}`}
          className={blockClass()}
          data-citation-popover-block={block.citekey ?? ""}
        >
          {block.kind === "entry" ? (
            <>
              <Entry block={block} />
              <EntryActions block={block} actions={actions} />
            </>
          ) : (
            <Broken block={block} pending={pending} />
          )}
        </div>
      ))}
    </>
  );
}

function NoteCitation({
  note,
  blocks,
  actions,
  pending,
}: {
  note: Inlines;
  blocks: readonly CitationPopoverBlock[];
  actions: CitationPopoverActions;
  pending: boolean;
}) {
  return (
    <div className={blockClass()} data-citation-popover-note>
      <div
        className={cn(entryTextClass(), "zt:text-foreground zt:select-text")}
      >
        <InlineContent nodes={note} />
      </div>
      <div className="zt:flex zt:flex-col zt:gap-1">
        {blocks.map((block, index) => (
          <div
            key={`${block.citekey}-${index}`}
            className="zt:grid zt:grid-cols-[max-content_minmax(0,1fr)] zt:items-center zt:gap-x-2"
            data-citation-popover-block={block.citekey ?? ""}
          >
            <span className={cn(gutterClass(), themeHook.entrySerial)}>
              {serialLabel(block, pending)}
            </span>
            {block.kind === "entry" ? (
              <EntryActions block={block} actions={actions} />
            ) : (
              <Broken block={block} pending={pending} />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function Broken({
  block,
  pending,
}: {
  block: UnresolvedCitationBlock | AmbiguousCitationBlock;
  pending: boolean;
}) {
  if (block.kind === "unresolved") {
    return (
      <div
        className={cn(
          entryTextClass(),
          pending ? "zt:text-muted-foreground" : "zt:text-destructive",
        )}
      >
        {brokenCitationMessage(block, pending)}
      </div>
    );
  }
  return (
    <div className="zt:flex zt:flex-col zt:gap-1">
      <div className={cn(entryTextClass(), "zt:text-destructive")}>
        {brokenCitationMessage(block, pending)}
      </div>
      <AmbiguousCandidates
        candidates={block.candidates}
        textClass={entryTextClass()}
      />
    </div>
  );
}

export function brokenCitationMessage(
  block: UnresolvedCitationBlock | AmbiguousCitationBlock,
  pending: boolean,
): string {
  if (block.kind === "ambiguous") {
    return m.references_citekey_ambiguous({ citekey: block.citekey });
  }
  return pending
    ? m.references_citekey_pending({ citekey: block.citekey })
    : m.references_citekey_unresolved({ citekey: block.citekey });
}

export function serialLabel(
  block: CitationPopoverBlock,
  pending: boolean,
): ReactNode {
  const serial = block.kind === "entry" ? block.serial : undefined;
  return (
    serial ?? (pending && block.kind === "unresolved" ? PENDING : NO_ENTRY)
  );
}

const blockClass = lazyClasses(() =>
  cn(
    "zt-citation-popover-block zt:flex zt:flex-col zt:gap-1 zt:border-t zt:border-border zt:px-3 zt:py-2 zt:first:border-t-0",
  ),
);

const entryTextClass = lazyClasses(() =>
  cn("zt:font-content zt:text-sm zt:leading-snug zt:break-words"),
);

const gutterClass = lazyClasses(() =>
  cn(
    "zt:min-w-5 zt:text-right zt:text-xs zt:text-muted-foreground zt:tabular-nums",
  ),
);

const NO_ENTRY = "⚠";

const PENDING = "…";

function Entry({ block }: { block: CitationEntryBlock }) {
  const gutter = entryGutter(block);
  return (
    <div
      className={cn(
        "zt:grid zt:items-baseline zt:gap-x-2",
        gutter === null
          ? "zt:grid-cols-[minmax(0,1fr)]"
          : "zt:grid-cols-[max-content_minmax(0,1fr)]",
      )}
    >
      {gutter !== null && (
        <span className={gutterClass()}>
          {isInlineGutter(gutter) ? <InlineContent nodes={gutter} /> : gutter}
        </span>
      )}
      <div
        className={cn(entryTextClass(), "zt:text-foreground zt:select-text")}
      >
        {block.content === null ? (
          block.summary
        ) : (
          <InlineContent nodes={block.content} />
        )}
      </div>
    </div>
  );
}

export function entryGutter(
  block: CitationEntryBlock,
): Inlines | number | null {
  return block.marker ?? block.serial ?? null;
}

function isInlineGutter(gutter: Inlines | number): gutter is Inlines {
  return Array.isArray(gutter);
}

function EntryActions({
  block,
  actions,
}: {
  block: CitationEntryBlock;
  actions: CitationPopoverActions;
}) {
  return (
    <div
      className="zt:flex zt:items-center zt:gap-0.5"
      data-citation-popover-actions
    >
      <EntryAction
        icon="file-text"
        label={m.references_open_note()}
        onClick={(event) => runEntryAction("note", block, { actions, event })}
      />
      <EntryAction
        icon="external-link"
        label={m.references_open_in_zotero()}
        onClick={(event) => runEntryAction("zotero", block, { actions, event })}
      />
      <EntryAction
        icon="library"
        label={m.library_view_show_in_library()}
        onClick={(event) =>
          runEntryAction("library", block, { actions, event })
        }
      />
      {(block.attachments === "unreadable" || block.attachments.length > 0) && (
        <EntryAction
          icon="paperclip"
          label={m.references_open_attachment()}
          onClick={(event) =>
            runEntryAction("attachment", block, { actions, event })
          }
        />
      )}
    </div>
  );
}

export type CitationPopoverEntryAction =
  | "note"
  | "zotero"
  | "library"
  | "attachment";

export function runEntryAction(
  action: CitationPopoverEntryAction,
  block: CitationEntryBlock,
  options: {
    readonly actions: CitationPopoverActions;
    readonly event: MouseEvent<HTMLElement>;
  },
): void {
  const { actions, event } = options;
  switch (action) {
    case "note":
      actions.onOpenNote(block, event);
      break;
    case "zotero":
      actions.onOpenInZotero(block);
      break;
    case "library":
      actions.onShowInLibrary(block);
      break;
    case "attachment":
      actions.onOpenAttachment(block, event);
      break;
  }
  actions.onDone();
}

const compactIconButton = lazyClasses(() =>
  cn("zt:p-1 zt:[--icon-size:var(--icon-xs)]"),
);

function EntryAction({
  icon,
  label,
  onClick,
}: {
  icon: IconName;
  label: string;
  onClick: (event: MouseEvent<HTMLElement>) => void;
}) {
  return (
    <IconButton
      icon={icon}
      onClick={onClick}
      onAuxClick={(event) => {
        if (event.button === 1) onClick(event);
      }}
      className={compactIconButton()}
      {...tooltipAttrs(label)}
    />
  );
}
