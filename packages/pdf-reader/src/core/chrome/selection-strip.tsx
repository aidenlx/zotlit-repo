/** @jsxImportSource preact */
import type { ReaderColor } from "#/core/extensions/contribution.ts";
import type { Chosen } from "#/core/selection/model.ts";
import type { Marks } from "#/core/selection/steps.ts";
import type { SelectedText } from "#/core/types.ts";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { ComponentChildren, JSX, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { useUniqueId } from "@zotlit/ui";

import {
  moveFocusToColors,
  useKeepFocusInReader,
  useReturnFocusToPaper,
} from "./focus.ts";
import { Button } from "./native/button.tsx";
import { IconButton } from "./native/icon-button.tsx";
import { TileButton } from "./native/tile-button.tsx";
import { ColorSwatches } from "./swatches.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { isChosen } from "#/core/selection/model.ts";
import { HANDLE_REACH } from "#/core/selection/overlay.ts";
import { marksOf } from "#/core/selection/steps.ts";
import { stripPlace } from "#/core/selection/strip-place.ts";
import { clientFrame } from "#/core/viewer/client-frame.ts";

function useChosen(): Chosen | null {
  const chosen = useAtomValue(useChrome().chosen);
  return isChosen(chosen) ? chosen : null;
}

function usePlaceAtWords(
  ref: RefObject<HTMLElement | null>,
  words: SelectedText,
): void {
  const { host, actions } = useChrome();
  useLayoutEffect(() => {
    const box = ref.current!;
    const pane = box.offsetParent!;
    const root = box.closest<HTMLElement>("[data-zpr-part='root']")!;
    const rail = pane.querySelector("[data-zpr-part='rail']");
    const place = () => {
      const { width, height } = box.getBoundingClientRect();
      const recent = box.querySelector("[data-zpr-part='selection-recent']");
      const isOpen = box.querySelector(
        "[data-zpr-part='selection-all-colors']",
      );
      const colors = isOpen ? null : recent;
      const heightWithAllColors =
        height + (colors?.getBoundingClientRect().height ?? 0);
      const at = stripPlace(
        { width, height, heightWithAllColors },
        {
          lines: actions.clientLinesOf(words),
          free: actions.paperInView(),
          rail: rail && rail.getBoundingClientRect(),
          handleReach: host.ownTextSelection ? HANDLE_REACH : 0,
          pointer: root.dataset.zprInput === "finger" ? "finger" : "mouse",
        },
      );
      box.style.visibility = at ? "" : "hidden";
      if (!at) return;
      const { localX, localY } = clientFrame(pane as HTMLElement);
      box.dataset.grows = at.grows;
      box.style.left = `${localX(at.left)}px`;
      box.style.top = `${localY(at.top)}px`;
    };
    place();
    const { ResizeObserver } = box.ownerDocument.defaultView!;
    const observer = new ResizeObserver(place);
    observer.observe(box);
    const stops = [actions.onPaperMove(place), host.lowerEdge.subscribe(place)];
    return () => {
      observer.disconnect();
      for (const stop of stops) stop();
    };
  }, [ref, host, actions, words]);
}

function useWordsOverBar(
  ref: RefObject<HTMLElement | null>,
  {
    words,
    handleReach = 0,
    bar: name = "bar",
  }: {
    readonly words?: SelectedText | undefined;
    readonly handleReach?: number;
    readonly bar?: "bar" | "foot-line";
  },
): void {
  const { actions } = useChrome();
  useLayoutEffect(() => {
    const root = ref.current!.closest("[data-zpr-part='root']")!;
    const bar = root.querySelector(`[data-zpr-part='${name}']`);
    if (!words || !bar) return;
    return actions.keepOverBar(bar, () => ({
      lines: actions.clientLinesOf(words),
      handleReach,
    }));
  }, [ref, actions, words, handleReach, name]);
}

function useReason(chosen: Chosen, marks: Marks | null): string | null {
  const { host } = useChrome();
  if (marks?.kind === "blocked") return marks.reason;
  return marks && !chosen.span ? host.t("pdf_reader_selection_unplaced") : null;
}

function CopyAndClose(props: {
  readonly children?: ComponentChildren;
}): JSX.Element {
  const { host, steps } = useChrome();
  return (
    <>
      <IconButton
        icon="lucide-copy"
        part="selection-copy"
        label={host.t("pdf_reader_copy")}
        onClick={() => void steps.copy()}
      />
      {props.children}
      <IconButton
        icon="lucide-x"
        part="selection-close"
        label={host.t("pdf_reader_close")}
        onClick={() => steps.close()}
      />
    </>
  );
}

function WhyNot(props: {
  readonly reason: string;
  readonly marks: Marks | null;
}): JSX.Element {
  const { reason, marks } = props;
  const action = marks?.kind === "blocked" ? marks.action : null;
  return (
    <>
      <span
        data-zpr-part="selection-reason"
        className="zpr:min-w-0 zpr:flex-1 zpr:px-2 zpr:text-sm zpr:leading-tight"
      >
        {reason}
      </span>
      {action && (
        <Button
          part="selection-help"
          label={action.name}
          onClick={() => action.run()}
        />
      )}
    </>
  );
}

function MoreButton(): JSX.Element {
  const { host, steps } = useChrome();
  return (
    <IconButton
      icon="lucide-more-horizontal"
      part="selection-more"
      label={host.t("pdf_reader_selection_more")}
      popup="menu"
      onClick={(button) => steps.openMore(button)}
    />
  );
}

export function Strip(): JSX.Element | null {
  const chosen = useChosen();
  return chosen && <StripAtWords chosen={chosen} />;
}

function StripBox(props: {
  readonly words: SelectedText;
  readonly colors: ComponentChildren;
  readonly children: ComponentChildren;
}): JSX.Element {
  const { host } = useChrome();
  const ref = useRef<HTMLDivElement>(null);
  const nameId = useUniqueId();
  const keepFocusInReader = useKeepFocusInReader();
  useReturnFocusToPaper(ref);
  useWordsOverBar(ref, {
    words: host.ownTextSelection ? props.words : undefined,
    handleReach: HANDLE_REACH,
    bar: "foot-line",
  });
  usePlaceAtWords(ref, props.words);
  return (
    <div
      ref={ref}
      role="group"
      aria-labelledby={nameId}
      data-zpr-part="selection-strip"
      onMouseDown={keepFocusInReader}
      className="zpr:absolute zpr:z-10 zpr:flex zpr:w-max zpr:max-w-[calc(100%-1rem)] zpr:flex-col zpr:rounded-md zpr:border zpr:border-border zpr:bg-pop zpr:p-0.5 zpr:text-foreground zpr:shadow-md zpr:data-[grows=up]:flex-col-reverse"
    >
      <span id={nameId} hidden>
        {host.t("pdf_reader_selection")}
      </span>
      <div className="zpr:flex zpr:max-w-prose zpr:items-center">
        {props.children}
      </div>
      {props.colors}
    </div>
  );
}

function CommentButton(): JSX.Element {
  const { host, steps } = useChrome();
  return (
    <IconButton
      icon="lucide-message-square"
      part="selection-comment"
      label={host.t("pdf_reader_selection_comment")}
      onClick={() => steps.comment()}
    />
  );
}

function StripAtWords(props: { readonly chosen: Chosen }): JSX.Element {
  const { chosen } = props;
  const { host, contributed, steps, widerSentence, allColorsFor } = useChrome();
  const hasWiderSentence = useAtomValue(widerSentence) !== null;
  const marks = marksOf(useAtomValue(contributed));
  const reason = useReason(chosen, marks);
  const hasAllColors = useAtomValue(allColorsFor) === chosen;
  const setAllColorsFor = useAtomSet(allColorsFor);
  const ready = marks?.kind === "ready" && reason === null ? marks : null;
  return (
    <StripBox
      words={chosen.selected}
      colors={
        hasAllColors &&
        ready && (
          <ColorSwatches
            label={host.t("pdf_reader_selection_color")}
            part="selection-all-colors"
            colors={ready.colors}
            value={null}
            onPick={(color) => steps.mark(color)}
          />
        )
      }
    >
      {reason !== null ? (
        <>
          <WhyNot reason={reason} marks={marks} />
          <CopyAndClose />
        </>
      ) : ready ? (
        <>
          <ColorSwatches
            label={host.t("pdf_reader_selection_color")}
            part="selection-recent"
            colors={ready.recent}
            value={null}
            onPick={(color) => steps.mark(color)}
          />
          <IconButton
            icon={hasAllColors ? "lucide-chevron-up" : "lucide-palette"}
            part="selection-colors"
            label={host.t("pdf_reader_selection_colors")}
            expanded={hasAllColors}
            onClick={() => setAllColorsFor(hasAllColors ? null : chosen)}
          />
          {hasWiderSentence && (
            <IconButton
              icon="lucide-text-select"
              part="selection-sentence"
              label={host.t("pdf_reader_selection_sentence")}
              onClick={(button) => {
                moveFocusToColors(button);
                steps.takeSentence();
              }}
            />
          )}
          <CommentButton />
          <CopyAndClose>
            <MoreButton />
          </CopyAndClose>
        </>
      ) : (
        <CopyAndClose>{chosen.span && <MoreButton />}</CopyAndClose>
      )}
    </StripBox>
  );
}

export function MadeStrip(): JSX.Element | null {
  const { contributed, justMade } = useChrome();
  const made = useAtomValue(justMade);
  const canMark = marksOf(useAtomValue(contributed))?.kind === "ready";
  return (
    made && (
      <StripBox words={made.words.selected} colors={<MadeSwatches />}>
        {canMark && <CommentButton />}
        <CopyAndClose>
          <MoreButton />
        </CopyAndClose>
      </StripBox>
    )
  );
}

function BarRow(props: {
  readonly words?: SelectedText;
  readonly handleReach?: number;
  readonly children: ComponentChildren;
}): JSX.Element {
  const { host } = useChrome();
  const ref = useRef<HTMLDivElement>(null);
  const nameId = useUniqueId();
  const keepFocusInReader = useKeepFocusInReader();
  useReturnFocusToPaper(ref);
  useWordsOverBar(ref, props);
  return (
    <div
      ref={ref}
      role="group"
      aria-labelledby={nameId}
      data-zpr-part="selection-row"
      onMouseDown={keepFocusInReader}
      className="zpr:flex zpr:h-full zpr:min-w-0 zpr:flex-1 zpr:items-center"
    >
      <span id={nameId} hidden>
        {host.t("pdf_reader_selection")}
      </span>
      {props.children}
    </div>
  );
}

function WordTiles(props: {
  readonly color: ReaderColor | null;
  readonly isMade: boolean;
  readonly hasMore: boolean;
}): JSX.Element {
  const { host, steps, copied } = useChrome();
  const isCopied = useAtomValue(copied) !== null;
  const { color, isMade, hasMore } = props;
  return (
    <>
      {color && (
        <>
          <TileButton
            icon="lucide-highlighter"
            part="selection-highlight"
            label={host.t("pdf_reader_selection_mark")}
            pressed={isMade}
            markColor={color.value}
            onClick={() => (isMade ? steps.close() : steps.mark())}
          />
          <TileButton
            icon="lucide-message-square"
            part="selection-comment"
            label={host.t("pdf_reader_selection_comment")}
            onClick={() => steps.comment()}
          />
        </>
      )}
      <TileButton
        icon={isCopied ? "lucide-check" : "lucide-copy"}
        part="selection-copy"
        label={host.t(isCopied ? "pdf_reader_copied" : "pdf_reader_copy")}
        onClick={() => void steps.copy()}
      />
      {hasMore && (
        <TileButton
          icon="lucide-more-horizontal"
          part="selection-more"
          label={host.t("pdf_reader_selection_more")}
          popup="menu"
          onClick={(button) => steps.openMore(button)}
        />
      )}
      <TileButton
        icon="lucide-x"
        part="selection-close"
        label={host.t("pdf_reader_close")}
        onClick={() => steps.close()}
      />
    </>
  );
}

export function StripRow(): JSX.Element | null {
  const chosen = useChosen();
  const marks = marksOf(useAtomValue(useChrome().contributed));
  return chosen && <ChosenRow chosen={chosen} marks={marks} />;
}

function ChosenRow(props: {
  readonly chosen: Chosen;
  readonly marks: Marks | null;
}): JSX.Element {
  const { chosen, marks } = props;
  const { host } = useChrome();
  const reason = useReason(chosen, marks);
  return (
    <BarRow
      words={chosen.selected}
      handleReach={host.ownTextSelection ? HANDLE_REACH : 0}
    >
      <WordTiles
        color={marks?.kind === "ready" && reason === null ? marks.color : null}
        isMade={false}
        hasMore={chosen.span !== null && reason === null}
      />
    </BarRow>
  );
}

export function StripReason(): JSX.Element | null {
  const chosen = useChosen();
  const marks = marksOf(useAtomValue(useChrome().contributed));
  return chosen && <ReasonAboveRow chosen={chosen} marks={marks} />;
}

function ReasonAboveRow(props: {
  readonly chosen: Chosen;
  readonly marks: Marks | null;
}): JSX.Element | null {
  const { chosen, marks } = props;
  const keepFocusInReader = useKeepFocusInReader();
  const reason = useReason(chosen, marks);
  return reason === null ? null : (
    <div
      className="zpr:flex zpr:items-center zpr:p-2"
      onMouseDown={keepFocusInReader}
    >
      <WhyNot reason={reason} marks={marks} />
    </div>
  );
}

export function MadeRow(): JSX.Element | null {
  const { contributed, justMade } = useChrome();
  const made = useAtomValue(justMade);
  const canMark = marksOf(useAtomValue(contributed))?.kind === "ready";
  return (
    made && (
      <BarRow words={made.words.selected}>
        <WordTiles color={canMark ? made.color : null} isMade hasMore />
      </BarRow>
    )
  );
}

function MadeSwatches(): JSX.Element | null {
  const { host, contributed, justMade, steps } = useChrome();
  const marks = marksOf(useAtomValue(contributed));
  const made = useAtomValue(justMade);
  return made && marks?.kind === "ready" ? (
    <ColorSwatches
      label={host.t("pdf_reader_selection_color")}
      part="selection-all-colors"
      colors={marks.colors}
      value={made.color.value}
      onPick={(color) => steps.recolor(color)}
    />
  ) : null;
}

export function MadeColors(): JSX.Element | null {
  const marks = marksOf(useAtomValue(useChrome().contributed));
  const keepFocusInReader = useKeepFocusInReader();
  return marks?.kind === "ready" ? (
    <div
      className="zpr:@container/colors zpr:flex zpr:min-h-(--zpr-bar-height)"
      onMouseDown={keepFocusInReader}
    >
      <MadeSwatches />
    </div>
  ) : null;
}

export function Said(): JSX.Element | null {
  const words = useAtomValue(useChrome().copied);
  return words && <SaidAtWords words={words} />;
}

function SaidAtWords(props: { readonly words: SelectedText }): JSX.Element {
  const { host } = useChrome();
  const ref = useRef<HTMLDivElement>(null);
  usePlaceAtWords(ref, props.words);
  return (
    <div
      ref={ref}
      role="status"
      data-zpr-part="said"
      className="zpr:pointer-events-none zpr:absolute zpr:z-10 zpr:w-max zpr:rounded-md zpr:border zpr:border-border zpr:bg-pop zpr:px-2 zpr:py-1 zpr:text-sm zpr:text-foreground zpr:shadow-md"
    >
      {host.t("pdf_reader_copied")}
    </div>
  );
}

export function SaidRow(): JSX.Element {
  const { host, actions } = useChrome();
  return (
    <BarRow>
      <span
        role="status"
        data-zpr-part="said"
        className="zpr:flex-1 zpr:px-2 zpr:text-sm zpr:text-foreground"
      >
        {host.t("pdf_reader_copied")}
      </span>
      <IconButton
        icon="lucide-x"
        part="said-close"
        label={host.t("pdf_reader_close")}
        onClick={() => actions.send({ type: "close-message" })}
      />
    </BarRow>
  );
}
