import { Equal } from "effect";
import type { App } from "obsidian";
import type { HTMLAttributes, RefObject } from "react";
import { useLayoutEffect, useRef, useState } from "react";

import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { claimClick, cn, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { useUniqueId } from "@zotlit/ui";
import { normalizeText } from "@zotlit/zotero-compat";

import type { Decision, WaitingStatus } from "./card-conflict.ts";
import { conflictPanel, waitingText } from "./card-conflict.ts";
import type { CardBlock, CardControl, HeldDraft } from "./card-controls.ts";
import { sameHeldDraft } from "./card-controls.ts";
import type { CommentRenderer } from "./comment-render.ts";
import type {
  CommentEntry,
  ConflictActions,
  HeldDraftActions,
  EditorSheet,
  EditorSheetProps,
  EditorSheetStatus,
  EditorSurface,
} from "./editor-sheet.ts";
import {
  clickEdits,
  commentCaretPoint,
  commentViewClass,
  renderEditorSheet,
  renderConflictPanel,
  renderHeldDraftPanel,
} from "./editor-sheet.ts";

type DivProps = Omit<HTMLAttributes<HTMLDivElement>, "children">;

export type { CommentEntry } from "./editor-sheet.ts";

export function commentPresentation(html: string | null): {
  empty: boolean;
  label: string;
  placeholder: string;
} {
  return {
    empty: html === null,
    label: m.annot_view_card_comment_label(),
    placeholder: m.annot_view_card_comment_placeholder(),
  };
}

export function controlEntry(
  control: CardControl,
  onPress: CommentEntry["onPress"],
): CommentEntry {
  return {
    disabled: control.disabled,
    blocked: control.blocked !== null,
    onPress,
  };
}

export function CommentView({
  surface,
  render,
  html,
  entry,
}: {
  surface: EditorSurface;
  render: CommentRenderer;
  html: string | null;
  entry?: CommentEntry;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const labelId = useUniqueId();
  useLayoutEffect(() => {
    if (!ref.current || html === null) return;
    return render(ref.current, html);
  }, [render, html]);
  const presentation = commentPresentation(html);
  const { empty } = presentation;
  const label = (
    <span key="label" id={labelId} hidden>
      {presentation.label}
    </span>
  );
  if (!entry) {
    return (
      <>
        {label}
        <div
          key="comment"
          ref={ref}
          className={commentViewClass(surface, false)}
        />
      </>
    );
  }
  const { disabled, blocked, onPress } = entry;
  const editable = !disabled && !blocked;
  return (
    <>
      {label}
      <div
        key={empty ? "empty" : "comment"}
        ref={ref}
        role="textbox"
        aria-multiline
        aria-labelledby={labelId}
        aria-placeholder={presentation.placeholder}
        aria-readonly={blocked || undefined}
        aria-disabled={disabled || undefined}
        tabIndex={0}
        className={cn(
          themeHook.annotCommentField,
          commentViewClass(surface, editable),
          empty && "zt:text-faint",
          empty && !editable && "zt:opacity-60",
        )}
        data-blocked={blocked ? "" : undefined}
        onClick={(e) => {
          if (disabled || !clickEdits(e)) return;
          claimClick(e);
          onPress(commentCaretPoint(e));
        }}
        onFocus={(e) => {
          if (editable && e.currentTarget.matches(":focus-visible")) onPress();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          if (!disabled) onPress();
        }}
      >
        {empty ? presentation.placeholder : null}
      </div>
    </>
  );
}

export interface EditorSheetSlotProps
  extends
    Omit<EditorSheetProps, "app" | "surface">,
    Omit<DivProps, "onChange" | "onSubmit"> {
  app: App;
  surface: EditorSurface;
  text?: string;
  status: EditorSheetStatus;
  sheetRef?: RefObject<EditorSheet | null>;
}

export function EditorSheetSlot({
  app,
  surface,
  field,
  value,
  text,
  status,
  sheetRef,
  onChange,
  onSubmit,
  onSave,
  onCancel,
  commit,
  onLeave,
  within,
  caretAt,
  ...rest
}: EditorSheetSlotProps) {
  const latest = useRef({
    field,
    value,
    status,
    onChange,
    onSubmit,
    onSave,
    onCancel,
    commit,
    onLeave,
    caretAt,
  });
  useLayoutEffect(() => {
    latest.current = {
      field,
      value,
      status,
      onChange,
      onSubmit,
      onSave,
      onCancel,
      commit,
      onLeave,
      caretAt,
    };
  });
  const sheet = useRef<EditorSheet | null>(null);
  const saves = onSave !== undefined;
  const leaves = onLeave !== undefined;
  const commitLabel = commit?.label;

  const host = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const at = latest.current;
    const created = renderEditorSheet(
      el,
      {
        app,
        surface,
        field: at.field,
        value: at.value,
        onChange: (value) => latest.current.onChange?.(value),
        onSubmit: () => latest.current.onSubmit(),
        onSave: saves ? () => latest.current.onSave?.() : undefined,
        onCancel: () => latest.current.onCancel(),
        commit:
          commitLabel === undefined
            ? undefined
            : {
                label: commitLabel,
                run: () => latest.current.commit?.run(),
              },
        onLeave: leaves ? (next) => latest.current.onLeave?.(next) : undefined,
        within,
        caretAt: at.caretAt,
      },
      at.status,
    );
    sheet.current = created;
    if (sheetRef) sheetRef.current = created;
    return () => {
      created[Symbol.dispose]();
      sheet.current = null;
      if (sheetRef?.current === created) sheetRef.current = null;
    };
  }, [app, surface, saves, leaves, commitLabel, within, sheetRef]);

  useLayoutEffect(() => {
    if (text === undefined || !sheet.current) return;
    const isSavedTyping = normalizeText(sheet.current.text()) === text;
    if (!isSavedTyping) sheet.current.editor.setText(text);
  }, [text]);

  const { readOnly, hint, manual, saveDisabled } = status;
  useLayoutEffect(() => {
    sheet.current?.update({ readOnly, hint, manual, saveDisabled });
  }, [readOnly, hint, manual, saveDisabled]);

  return <div ref={host} {...rest} />;
}

export function HeldDraftSlot({
  held,
  surface,
  actions,
  entry,
  ...rest
}: {
  held: HeldDraft;
  surface: EditorSurface;
  actions: HeldDraftActions;
  entry?: CommentEntry;
} & DivProps) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(actions);
  const latestPress = useRef(entry?.onPress);
  useLayoutEffect(() => {
    latest.current = actions;
    latestPress.current = entry?.onPress;
  });
  const opens = entry !== undefined;
  const disabled = entry?.disabled ?? false;
  const blocked = entry?.blocked ?? false;
  const [stable, setStable] = useState(held);
  if (!sameHeldDraft(stable, held)) setStable(held);
  useLayoutEffect(() => {
    if (!ref.current) return;
    renderHeldDraftPanel(ref.current, stable, {
      surface,
      actions: boundHeldActions(latest),
      entry: opens
        ? { disabled, blocked, onPress: () => latestPress.current?.() }
        : undefined,
    });
  }, [stable, surface, opens, disabled, blocked]);
  return <div ref={ref} {...rest} />;
}

export function UnsentMark({
  unsent,
  className,
}: {
  unsent: WaitingStatus;
  className?: string;
}) {
  return (
    <span
      role="img"
      className={cn(
        "zt:flex zt:shrink-0 zt:items-center zt:text-muted-foreground",
        className,
      )}
      {...tooltipAttrs(waitingText(unsent))}
    >
      <Icon name="cloud-upload" size="xs" />
    </span>
  );
}

export function ConflictPanelSlot({
  conflict,
  block,
  surface,
  actions,
}: {
  conflict: Decision;
  block: CardBlock | null;
  surface: EditorSurface;
  actions: ConflictActions;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  });
  const panel = conflictPanel(conflict, block);
  const [stable, setStable] = useState(panel);
  if (!Equal.equals(stable, panel)) setStable(panel);
  useLayoutEffect(() => {
    if (!ref.current) return;
    renderConflictPanel(ref.current, stable, {
      surface,
      actions: boundConflictActions(latest),
    });
  }, [stable, surface]);
  return <div ref={ref} />;
}

function boundHeldActions(
  latest: RefObject<HeldDraftActions>,
): HeldDraftActions {
  return {
    save: () => latest.current.save(),
    allowEditing: () => latest.current.allowEditing(),
    discard: () => latest.current.discard(),
  };
}

function boundConflictActions(
  latest: RefObject<ConflictActions>,
): ConflictActions {
  return {
    allowEditing: () => latest.current.allowEditing(),
    applyAgain: () => latest.current.applyAgain(),
    keepBoth: () => latest.current.keepBoth(),
    discardConflict: () => latest.current.discardConflict(),
  };
}
