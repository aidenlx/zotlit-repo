import type { Inlines } from "#core/pandoc/ast.ts";
import type { ReferenceSource } from "#obsidian/citation-index/service.ts";
import type { DocumentPresentationFailure } from "#obsidian/pandoc/document-presentation.ts";
import type { PandocEngineStatus } from "#obsidian/pandoc/service.ts";
import type { ReferenceEntry } from "#obsidian/references/entries.ts";
import type {
  ReferencesContent,
  ReferencesCopyBlock,
  ReferencesState,
} from "#obsidian/references/state.ts";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { IconName } from "obsidian";
import type { MouseEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import { Notice } from "@zotlit/obsidian-kit/components/notice.tsx";
import { Button } from "@zotlit/obsidian-kit/components/obsidian/button.tsx";
import { IconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import { PaneMessage } from "@zotlit/obsidian-kit/components/pane-state.tsx";
import { SidebarToolbar } from "@zotlit/obsidian-kit/components/sidebar-toolbar.tsx";
import { cn, lazyClasses, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  openPackPage,
  packStatusSentence,
  unreadableLibraryText,
} from "@zotlit/plugin-services/obsidian/managed-binary/pack-row.ts";
import { zoteroStateAtom } from "@zotlit/zotero-reads/client/atoms.ts";

import { useReferenceActions } from "./actions.ts";
import { useReferencesModel } from "./model.ts";

import { AmbiguousCandidates } from "#obsidian/citation-index/ambiguous-candidates.tsx";
import {
  noteProfileFailureText,
  profileSwitchPath,
} from "#obsidian/pandoc/document-presentation.ts";
import { InlineContent } from "#obsidian/pandoc/inline-content.tsx";
import { engineUsable, PANDOC_ENGINE } from "#obsidian/pandoc/service.ts";
import { referencesSelectionAtom } from "#obsidian/references/atoms.ts";

export function References() {
  const actions = useReferenceActions();
  const model = useReferencesModel();
  const retryScan = useAtomRefresh(model.scanned);
  const {
    entries,
    listMode,
    engine,
    engineHintDismissed,
    formattingFailed,
    documentPresentationError,
    content,
  } = useAtomValue(model.state);
  const recovery =
    documentPresentationError &&
    documentProfileRecovery(documentPresentationError);
  const { numbered, serials, guttered } = referencesListPresentation(listMode);
  const { path } = useAtomValue(referencesSelectionAtom);
  const unreadable = useUnreadableText();

  return (
    <div className="zt:flex zt:h-full zt:flex-col zt:overflow-hidden">
      <Toolbar />
      <div
        className="zt:flex zt:min-h-0 zt:flex-1 zt:flex-col zt:overflow-y-auto"
        data-references-scroll
      >
        <EngineSurface status={engine} hintDismissed={engineHintDismissed} />
        {documentPresentationError !== null && engineUsable(engine) && (
          <Banner
            tone="warning"
            title={documentPresentationTitle(documentPresentationError)}
          >
            {documentPresentationBody(documentPresentationError)}
            {recovery && (
              <Button
                data-profile-recovery
                onClick={() => actions.onSwitchProfile(recovery.target)}
              >
                {recovery.label}
              </Button>
            )}
          </Banner>
        )}
        {formattingFailed && engineUsable(engine) && (
          <Banner tone="warning" title={m.references_format_failed_title()}>
            {m.references_format_failed_body()}
          </Banner>
        )}
        {content === "list" ? (
          <ReferenceList
            key={path}
            entries={entries}
            numbered={numbered}
            serials={serials}
            guttered={guttered}
          />
        ) : content === "loading" ? (
          <PaneMessage size="compact" role="status" data-references-loading>
            {m.references_loading()}
          </PaneMessage>
        ) : content === "scan-failed" ? (
          <PaneMessage
            size="compact"
            role="alert"
            data-references-scan-failed
            actions={
              <Button onClick={retryScan}>{m.references_scan_retry()}</Button>
            }
          >
            {m.references_scan_failed()}
          </PaneMessage>
        ) : (
          <PaneMessage size="compact" data-references-empty>
            {referencesMessage(content, unreadable)}
          </PaneMessage>
        )}
      </div>
    </div>
  );
}

const REFERENCES_PAGE = 200;

function ReferenceList({
  entries,
  numbered,
  serials,
  guttered,
}: {
  entries: readonly ReferenceEntry[];
  numbered: boolean;
  serials: boolean;
  guttered: boolean;
}) {
  const [limit, setLimit] = useState(REFERENCES_PAGE);
  const more = useRef<HTMLLIElement>(null);
  const shown = entries.slice(0, limit);
  useEffect(() => {
    const sentinel = more.current;
    const view = sentinel?.ownerDocument.defaultView;
    if (!sentinel || !view) return;
    const observer = new view.IntersectionObserver(
      ([seen]) => {
        if (seen?.isIntersecting) setLimit(limit + REFERENCES_PAGE);
      },
      {
        root: sentinel.closest("[data-references-scroll]"),
        rootMargin: "600px",
      },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [limit, shown.length]);

  return (
    <ul
      className={cn(
        "zt:grid zt:gap-x-2 zt:text-sm",
        guttered
          ? "zt:grid-cols-[max-content_minmax(0,1fr)_max-content]"
          : "zt:grid-cols-[minmax(0,1fr)_max-content]",
      )}
    >
      {shown.map((entry) => (
        <Reference
          key={entry.id}
          entry={entry}
          numbered={numbered}
          serials={serials}
          guttered={guttered}
        />
      ))}
      {shown.length < entries.length && (
        <li ref={more} className="zt:col-span-full" data-references-more />
      )}
    </ul>
  );
}

function Toolbar() {
  const actions = useReferenceActions();
  const copy = useAtomValue(useReferencesModel().state).copy;
  const copyReady = copy.kind === "ready";

  return (
    <SidebarToolbar className="zt:shrink-0">
      <SidebarToolbar.Actions className="zt:w-full">
        <IconButton
          icon="clipboard-copy"
          data-references-copy-bibliography
          disabled={!copyReady}
          {...tooltipAttrs(
            copyReady
              ? m.references_copy_bibliography()
              : copyBlockedReason(copy.reason),
          )}
          onClick={() => {
            if (copy.kind === "ready") {
              void actions.onCopyBibliography(copy.target);
            }
          }}
        />
        <IconButton
          icon="book-type"
          data-references-change-style
          {...tooltipAttrs(m.references_change_style())}
          onClick={actions.onChangeStyle}
        />
      </SidebarToolbar.Actions>
    </SidebarToolbar>
  );
}

function useUnreadableText(): string {
  const pack = useAtomValue(zoteroStateAtom, ({ error }) => error?.pack);
  return unreadableLibraryText(pack, m.references_db_unavailable());
}

function referencesMessage(
  content: Exclude<ReferencesContent, "list" | "loading" | "scan-failed">,
  unreadable: string,
): string {
  switch (content) {
    case "no-note":
      return m.references_no_note();
    case "empty":
      return m.references_empty();
    case "db-unavailable":
      return unreadable;
  }
}

export function documentProfileRecovery(failure: DocumentPresentationFailure) {
  const target = profileSwitchPath(failure);
  return target === undefined
    ? null
    : { target, label: m.profile_switch_recovery() };
}

export function documentPresentationTitle(
  failure: DocumentPresentationFailure,
): string {
  if (failure.kind !== "unusable")
    return m.references_document_profile_failed_title();
  switch (failure.property) {
    case "language":
      return m.references_document_language_failed_title();
    case "profile":
      return m.references_document_profile_failed_title();
    case "profile-style":
      return m.references_profile_style_failed_title();
    case "style":
      return m.references_document_style_failed_title();
  }
}

export function documentPresentationBody(
  failure: DocumentPresentationFailure,
): string {
  if (failure.kind !== "unusable") return noteProfileFailureText(failure);
  switch (failure.property) {
    case "language":
      return m.references_document_language_failed_body();
    case "profile":
      return noteProfileFailureText(failure);
    case "profile-style":
      return m.references_profile_style_failed_body({
        style: failure.styleId,
      });
    case "style":
      return m.references_document_style_failed_body();
  }
}

export function copyBlockedReason(reason: ReferencesCopyBlock): string {
  switch (reason) {
    case "no-note":
      return m.references_copy_blocked_no_note();
    case "no-references":
      return m.references_copy_blocked_no_references();
    case "pending":
      return m.references_copy_blocked_pending();
    case "scan-failed":
      return m.references_copy_blocked_scan_failed();
    case "unavailable":
      return m.references_copy_blocked_unavailable();
    case "failed":
      return m.references_copy_blocked_failed();
    case "errors":
      return m.references_copy_blocked_errors();
  }
}

const revealOnHover = lazyClasses(() =>
  cn(
    "zt:opacity-0 zt:transition-opacity zt:delay-0 zt:duration-150 zt:group-focus-within:opacity-100 zt:group-hover:opacity-100 zt:group-hover:delay-100",
  ),
);

const compactIconButton = lazyClasses(() =>
  cn("zt:p-1 zt:[--icon-size:var(--icon-xs)]"),
);

function Reference({
  entry,
  numbered,
  serials,
  guttered,
}: {
  entry: ReferenceEntry;
  numbered: boolean;
  serials: boolean;
  guttered: boolean;
}) {
  const actions = useReferenceActions();
  const pending =
    useAtomValue(useReferencesModel().state).citekeyResolution === null;
  const unreadable = useUnreadableText();
  const presentation = referencePresentation(entry, {
    numbered,
    serials,
    pending,
    unreadable,
  });
  const { source } = presentation;
  const occurrenceCount = entry.occurrences.length;

  return (
    <li className="zt:group zt:col-span-full zt:grid zt:grid-cols-subgrid zt:items-baseline zt:border-b zt:border-border zt:px-3 zt:py-2">
      {guttered && (
        <span
          className={cn(
            "zt:min-w-5 zt:text-right zt:text-xs zt:text-muted-foreground zt:tabular-nums",
            presentation.warning && "zt:text-destructive",
          )}
        >
          {isInlineGutter(presentation.gutter) ? (
            <InlineContent nodes={presentation.gutter} />
          ) : (
            presentation.gutter
          )}
        </span>
      )}
      <div className="zt:min-w-0">
        <div className="zt:select-text">
          <ReferenceBody
            entry={entry}
            pending={pending}
            unreadable={unreadable}
          />
        </div>
        <div className="zt:grid zt:grid-rows-[0fr] zt:transition-[grid-template-rows] zt:delay-0 zt:duration-150 zt:ease-out zt:group-focus-within:grid-rows-[1fr] zt:group-hover:grid-rows-[1fr] zt:group-hover:delay-100">
          <div className={cn("zt:overflow-hidden", revealOnHover())}>
            <div className="zt:flex zt:items-center zt:gap-0.5 zt:pt-1">
              <EntryAction
                icon="file-text"
                label={presentation.noteLabel}
                disabled={presentation.noteDisabled}
                onClick={() => actions.onOpenNote(entry)}
              />
              {source && (
                <>
                  <EntryAction
                    icon="external-link"
                    label={m.references_open_in_zotero()}
                    onClick={() => actions.onOpenInZotero(source)}
                  />
                  <EntryAction
                    icon="library"
                    label={m.library_view_show_in_library()}
                    onClick={() => actions.onShowInLibrary(source)}
                  />
                  {source.attachments !== "unreadable" &&
                    source.attachments.length > 0 && (
                      <EntryAction
                        icon="paperclip"
                        label={m.references_open_attachment()}
                        onClick={(event) =>
                          actions.onOpenAttachment(source, event)
                        }
                      />
                    )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="zt:relative zt:self-start">
        <EntryAction
          icon="chevron-right"
          label={m.references_go_to_occurrence({ count: occurrenceCount })}
          onClick={() => actions.onSelect(entry)}
        />
        {occurrenceCount > 1 && (
          <span
            aria-hidden
            className="zt:pointer-events-none zt:absolute zt:top-0 zt:left-0 zt:text-2xs zt:leading-none zt:text-muted-foreground zt:tabular-nums"
          >
            {occurrenceCount}
          </span>
        )}
      </div>
    </li>
  );
}

export function referencePresentation(
  entry: ReferenceEntry,
  {
    numbered,
    serials,
    pending,
    unreadable,
  }: {
    numbered: boolean;
    serials: boolean;
    pending: boolean;
    unreadable: string;
  },
): {
  gutter: Inlines | number | string | undefined;
  warning: boolean;
  noteLabel: string;
  noteDisabled: boolean;
  source: ReferenceSource | undefined;
} {
  switch (entry.kind) {
    case "rendered":
      return {
        gutter: entry.marker ?? (serials ? entry.serial : undefined),
        warning: false,
        noteLabel: m.references_open_note(),
        noteDisabled: false,
        source: entry.source,
      };
    case "summary":
      return {
        gutter: numbered ? entry.refNumber : undefined,
        warning: false,
        noteLabel: m.references_open_note(),
        noteDisabled: false,
        source: entry.source,
      };
    case "unrendered":
      return {
        gutter: "⚠",
        warning: true,
        noteLabel: m.references_open_note(),
        noteDisabled: false,
        source: entry.source,
      };
    case "unreadable":
      return {
        gutter: "⚠",
        warning: true,
        noteLabel: unreadable,
        noteDisabled: true,
        source: undefined,
      };
    case "ineligible":
      return {
        gutter: "⚠",
        warning: true,
        noteLabel: m.references_item_ineligible({ key: entry.key }),
        noteDisabled: true,
        source: undefined,
      };
    case "missing":
      return {
        gutter: "⚠",
        warning: true,
        noteLabel: m.references_open_note_missing(),
        noteDisabled: true,
        source: undefined,
      };
    case "unresolved":
      if (pending) {
        return {
          gutter: "…",
          warning: false,
          noteLabel: m.references_open_note_pending(),
          noteDisabled: true,
          source: undefined,
        };
      }
      return {
        gutter: "⚠",
        warning: true,
        noteLabel:
          "annotationKey" in entry
            ? m.references_annotation_unresolved({
                annotationKey: entry.annotationKey,
              })
            : m.references_open_note_unresolved(),
        noteDisabled: true,
        source: undefined,
      };
    case "ambiguous":
      return {
        gutter: "⚠",
        warning: true,
        noteLabel: m.references_open_note_ambiguous(),
        noteDisabled: true,
        source: undefined,
      };
    case "malformed":
      return {
        gutter: "⚠",
        warning: true,
        noteLabel:
          entry.occurrences[0]!.kind === "annotation"
            ? m.references_annotation_link_invalid()
            : m.references_open_note_invalid_fragment(),
        noteDisabled: true,
        source: undefined,
      };
  }
}

function isInlineGutter(
  gutter: Inlines | number | string | undefined,
): gutter is Inlines {
  return Array.isArray(gutter);
}

export function referencesListPresentation(
  listMode: ReferencesState["listMode"],
): {
  numbered: boolean;
  serials: boolean;
  guttered: boolean;
} {
  const numbered = listMode.kind === "minimal";
  const serials = listMode.kind === "bibliography" && listMode.entrySerials;
  return {
    numbered,
    serials,
    guttered:
      numbered ||
      serials ||
      (listMode.kind === "bibliography" && listMode.hasEntryMarkers),
  };
}

export function referenceBodyText(
  entry: ReferenceEntry,
  pending: boolean,
  unreadable: string,
): string | undefined {
  switch (entry.kind) {
    case "rendered":
      return undefined;
    case "summary":
    case "unrendered":
      return entry.source.summary;
    case "unreadable":
      return unreadable;
    case "ineligible":
      return m.references_item_ineligible({ key: entry.key });
    case "missing":
      return m.references_item_missing({
        linkpath: entry.linkpath ?? `@${entry.occurrences[0]!.raw}`,
      });
    case "unresolved":
      return pending
        ? "annotationKey" in entry
          ? m.references_annotation_pending({
              annotationKey: entry.annotationKey,
            })
          : m.references_citekey_pending({ citekey: entry.citekey })
        : "annotationKey" in entry
          ? m.references_annotation_unresolved({
              annotationKey: entry.annotationKey,
            })
          : m.references_citekey_unresolved({ citekey: entry.citekey });
    case "ambiguous":
      return m.references_citekey_ambiguous({ citekey: entry.citekey });
    case "malformed":
      return entry.occurrences[0]!.kind === "annotation"
        ? m.references_annotation_link_invalid()
        : m.references_citation_fragment_invalid();
  }
}

function ReferenceBody({
  entry,
  pending,
  unreadable,
}: {
  entry: ReferenceEntry;
  pending: boolean;
  unreadable: string;
}) {
  const textClass = cn(
    "zt:font-content zt:text-sm zt:leading-snug zt:break-words",
  );
  switch (entry.kind) {
    case "rendered":
      return (
        <span className={cn(textClass, "zt:text-foreground")}>
          <InlineContent nodes={entry.content} />
        </span>
      );
    case "ambiguous":
      return (
        <div className="zt:flex zt:flex-col zt:gap-1">
          <span className={cn(textClass, "zt:text-destructive")}>
            {referenceBodyText(entry, pending, unreadable)}
          </span>
          <AmbiguousCandidates
            candidates={entry.candidates}
            textClass={textClass}
          />
        </div>
      );
    default:
      return (
        <span
          className={cn(
            textClass,
            (entry.kind === "summary" || entry.kind === "unrendered") &&
              "zt:text-foreground",
            entry.kind === "unresolved" && pending
              ? "zt:text-muted-foreground"
              : entry.kind !== "summary" &&
                  entry.kind !== "unrendered" &&
                  entry.kind !== "unreadable" &&
                  entry.kind !== "ineligible" &&
                  "zt:text-destructive",
          )}
        >
          {referenceBodyText(entry, pending, unreadable)}
        </span>
      );
  }
}

function EntryAction({
  icon,
  label,
  onClick,
  disabled,
}: {
  icon: IconName;
  label: string;
  onClick: (event: MouseEvent<HTMLElement>) => void;
  disabled?: boolean;
}) {
  return (
    <IconButton
      icon={icon}
      onClick={onClick}
      disabled={disabled}
      className={compactIconButton()}
      {...tooltipAttrs(label)}
    />
  );
}

function EngineSurface({
  status,
  hintDismissed,
}: {
  status: PandocEngineStatus;
  hintDismissed: boolean;
}) {
  const actions = useReferenceActions();

  if (status === null) return null;
  switch (status.kind) {
    case "ready":
      return null;
    case "pack-absent":
      return hintDismissed ? null : (
        <Banner
          title={m.references_engine_hint_title()}
          action={
            <Button
              variant="cta"
              onClick={() => openPackPage(PANDOC_ENGINE.pack)}
            >
              {m.settings_resource_pack_open()}
            </Button>
          }
          onDismiss={actions.onDismissEngineHint}
        >
          {m.references_engine_hint_body()}
        </Banner>
      );
    case "pack-outdated":
    case "plugin-outdated":
    case "pack-damaged":
    case "failed":
      return (
        <Banner
          tone="warning"
          title={m.references_engine_failed_title()}
          action={
            <Button variant="cta" onClick={actions.onOpenEngineSettings}>
              {m.references_engine_open_settings()}
            </Button>
          }
        >
          {packStatusSentence(PANDOC_ENGINE.pack, status)}
        </Banner>
      );
  }
}

function Banner({
  tone = "normal",
  title,
  action,
  onDismiss,
  children,
}: {
  tone?: "normal" | "warning";
  title: string;
  action?: ReactNode;
  onDismiss?: () => void;
  children: ReactNode;
}) {
  return (
    <Notice
      variant="callout"
      tone="warning"
      announce="none"
      className="zt:relative zt:shrink-0"
      data-references-banner
    >
      <div className="zt:flex zt:flex-col zt:gap-2">
        <div>
          <div
            className={cn(
              "zt:font-medium",
              onDismiss && "zt:pe-6",
              tone === "warning" && "zt:text-warning",
            )}
          >
            {title}
          </div>
          {children}
        </div>
        {action != null && action !== false && action !== "" && (
          <div className="zt:flex zt:justify-end">{action}</div>
        )}
      </div>
      {onDismiss && (
        <IconButton
          className={cn("zt:absolute zt:end-2 zt:top-2", compactIconButton())}
          icon="x"
          onClick={onDismiss}
          {...tooltipAttrs(m.references_engine_hint_dismiss())}
        />
      )}
    </Notice>
  );
}
