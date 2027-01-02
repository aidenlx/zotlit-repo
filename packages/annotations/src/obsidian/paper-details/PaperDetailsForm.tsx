import type {
  PaperlessFile,
  Screen,
  Way,
  WayName,
} from "#core/paper-details/model.ts";
import { useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { createPortal } from "react-dom";

import { Notice } from "@zotlit/obsidian-kit/components/notice.tsx";
import { Button } from "@zotlit/obsidian-kit/components/obsidian/button.tsx";
import { PaneState } from "@zotlit/obsidian-kit/components/pane-state.tsx";
import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { useUniqueId } from "@zotlit/ui";

import { screenAtom } from "./atoms.ts";
import {
  blockText,
  failureText,
  hintText,
  optionText,
  resultText,
  submitText,
  undoneText,
  undoRefusalText,
  undoText,
} from "./copy.ts";

import { wayChoices } from "#core/paper-details/model.ts";

export interface ChosenPaper {
  readonly key: string;
  readonly title: string;
}

export interface PaperDetailsGestures {
  readonly online: boolean;
  readonly footer: HTMLElement;
  readonly submit: (way: Way) => void;
  readonly undo: () => void;
  readonly close: () => void;
  readonly choosePaper: (file: PaperlessFile) => Promise<ChosenPaper | null>;
}

const underLabel = lazyClasses(() =>
  cn("zt:ps-[calc(var(--checkbox-size)+6px)]"),
);

const column = lazyClasses(() => cn("zt:flex zt:flex-col zt:gap-4"));
const heading = lazyClasses(() =>
  cn("zt:m-0 zt:text-base zt:font-semibold zt:break-words zt:text-foreground"),
);
const mutedText = lazyClasses(() =>
  cn("zt:m-0 zt:text-sm zt:text-muted-foreground"),
);

export function PaperDetailsForm({
  attachmentKey,
  gestures,
}: {
  attachmentKey: string;
  gestures: PaperDetailsGestures;
}) {
  const screen = useAtomValue(screenAtom(attachmentKey));
  switch (screen._tag) {
    case "Loading":
      return <Message title={m.paper_details_loading()} gestures={gestures} />;
    case "NotInLibrary":
      return (
        <Message
          title={m.paper_details_not_in_library_title()}
          description={m.paper_details_not_in_library_desc()}
          gestures={gestures}
        />
      );
    case "HasPaper":
      return (
        <Message
          title={m.paper_details_has_paper_title()}
          description={screen.title}
          gestures={gestures}
        />
      );
    case "Result":
      return <ResultCard screen={screen} gestures={gestures} />;
    case "Form":
      return <Ways key={attachmentKey} screen={screen} gestures={gestures} />;
  }
}

function Message({
  gestures: { footer, close },
  ...state
}: {
  title: string;
  description?: string;
  gestures: Pick<PaperDetailsGestures, "footer" | "close">;
}) {
  return (
    <>
      <PaneState {...state} />
      {createPortal(
        <Button onClick={close}>{m.paper_details_close()}</Button>,
        footer,
      )}
    </>
  );
}

function Ways({
  screen: { file, blocks, run },
  gestures: { online, footer, submit, close, choosePaper },
}: {
  screen: Extract<Screen, { _tag: "Form" }>;
  gestures: PaperDetailsGestures;
}) {
  const [wanted, setWanted] = useState<WayName | null>(
    run === null || run._tag === "Undone" ? null : run.way,
  );
  const [identifier, setIdentifier] = useState("");
  const [title, setTitle] = useState(file.title);
  const [paper, setPaper] = useState<ChosenPaper | null>(null);
  const groupId = useUniqueId();
  const { available, blocked } = wayChoices(blocks);
  const chosen = wanted ?? available[0] ?? null;
  const isWorking = run?._tag === "Working";

  const ways: Record<WayName, Way | null> = {
    recognize: { name: "recognize" },
    identifier: identifier.trim()
      ? { name: "identifier", text: identifier.trim() }
      : null,
    existing: paper && { name: "existing", paperKey: paper.key },
    title: title.trim() ? { name: "title", title: title.trim() } : null,
  };
  const way =
    chosen !== null && blocks[chosen] === null && !isWorking
      ? ways[chosen]
      : null;
  const send = () => {
    if (way !== null) submit(way);
  };
  const pick = () =>
    void choosePaper(file).then((found) => found && setPaper(found));
  const choose = (name: WayName) => {
    setWanted(name);
    if (name === "existing" && paper === null) pick();
  };

  const inputs: Record<WayName, ReactNode> = {
    recognize: null,
    identifier: (
      <input
        type="text"
        aria-label={m.paper_details_identifier_label()}
        spellCheck={false}
        value={identifier}
        disabled={isWorking}
        onChange={(event) => setIdentifier(event.currentTarget.value)}
      />
    ),
    existing: (
      <div className={cn("zt:flex zt:flex-col zt:items-start zt:gap-2")}>
        {paper && (
          <p className={cn("zt:m-0 zt:text-sm zt:break-words")}>
            {paper.title}
          </p>
        )}
        <Button disabled={isWorking} onClick={pick}>
          {paper
            ? m.paper_details_existing_change()
            : m.paper_details_existing_choose()}
        </Button>
      </div>
    ),
    title: (
      <input
        type="text"
        aria-label={m.paper_details_title_label()}
        value={title}
        disabled={isWorking}
        onChange={(event) => setTitle(event.currentTarget.value)}
      />
    ),
  };

  return (
    <form
      className={column()}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {run?._tag === "Undone" && (
        <Notice variant="outline">{undoneText(run.given)}</Notice>
      )}
      <div className={cn("zt:flex zt:flex-col zt:gap-1")}>
        <p className={cn("zt:m-0 zt:text-sm zt:font-medium zt:break-words")}>
          {file.title}
        </p>
        <p id={groupId} className={cn("zt:m-0 zt:text-sm")}>
          {m.paper_details_ways_label()}
        </p>
      </div>
      <div
        role="radiogroup"
        aria-labelledby={groupId}
        className={cn("zt:flex zt:flex-col zt:gap-3")}
      >
        {available.map((name) => (
          <div key={name} className={cn("zt:flex zt:flex-col zt:gap-2")}>
            <WayOption
              name={name}
              group={groupId}
              isChosen={name === chosen}
              disabled={isWorking}
              onChoose={choose}
            />
            {name === chosen && (
              <div className={cn(underLabel(), "zt:flex zt:flex-col zt:gap-2")}>
                {inputs[name]}
                <p className={mutedText()}>{hintText(name, { online })}</p>
                {run?._tag === "Failed" && run.way === name && (
                  <Notice variant="outline" tone="error">
                    {failureText(run.reason, { way: name, online })}
                  </Notice>
                )}
                {isWorking && (
                  <Notice>
                    {name === "recognize" || name === "identifier"
                      ? m.paper_details_working_lookup()
                      : m.paper_details_working_write()}
                  </Notice>
                )}
              </div>
            )}
          </div>
        ))}
        {blocked.map(({ block, ways: names }) => (
          <div
            key={block}
            data-paper-block={block}
            className={cn("zt:flex zt:flex-col zt:gap-2")}
          >
            {names.map((name) => (
              <WayOption
                key={name}
                name={name}
                group={groupId}
                isChosen={name === chosen}
                describedBy={`${groupId}-${block}`}
                disabled
                onChoose={choose}
              />
            ))}
            <p
              id={`${groupId}-${block}`}
              className={cn(underLabel(), mutedText())}
            >
              {blockText(block)}
            </p>
          </div>
        ))}
      </div>
      {createPortal(
        <>
          <Button onClick={close}>
            {isWorking ? m.paper_details_close() : m.paper_details_cancel()}
          </Button>
          <Button
            variant="cta"
            loading={isWorking}
            disabled={way === null}
            onClick={send}
          >
            {submitText(chosen)}
          </Button>
        </>,
        footer,
      )}
    </form>
  );
}

function WayOption({
  name,
  group,
  isChosen,
  disabled,
  describedBy,
  onChoose,
}: {
  name: WayName;
  group: string;
  isChosen: boolean;
  disabled: boolean;
  describedBy?: string;
  onChoose: (name: WayName) => void;
}) {
  return (
    <label
      className={cn(
        "zt:flex zt:items-center zt:text-sm zt:has-disabled:text-muted-foreground",
      )}
    >
      <input
        type="radio"
        name={group}
        value={name}
        checked={isChosen}
        disabled={disabled}
        aria-describedby={describedBy}
        onChange={() => onChoose(name)}
      />
      {optionText(name)}
    </label>
  );
}

function ResultCard({
  screen: { given, undo },
  gestures,
}: {
  screen: Extract<Screen, { _tag: "Result" }>;
  gestures: PaperDetailsGestures;
}) {
  const isUndoing = undo === "running";
  return (
    <section data-paper-result={given.way} className={column()}>
      <div className={cn("zt:flex zt:flex-col zt:gap-1")}>
        <div role="heading" aria-level={2} className={heading()}>
          {given.paper.title}
        </div>
        {given.paper.byline !== "" && (
          <p className={mutedText()}>{given.paper.byline}</p>
        )}
      </div>
      <div className={cn("zt:flex zt:flex-col zt:gap-2")}>
        <p role="status" className={cn("zt:m-0 zt:text-sm zt:break-words")}>
          {resultText(given)}{" "}
          {given.renamedTo !== null &&
            m.paper_details_done_renamed({ filename: given.renamedTo })}
        </p>
        <p className={mutedText()}>
          {undoText(given)}{" "}
          {given.undo !== null && m.paper_details_undo_later()}
        </p>
      </div>
      {typeof undo === "object" && (
        <Notice variant="outline" tone="warning">
          {undoRefusalText(undo.refused)}
        </Notice>
      )}
      {createPortal(
        <>
          {given.undo !== null && (
            <Button
              loading={isUndoing}
              disabled={isUndoing}
              onClick={gestures.undo}
            >
              {isUndoing ? m.paper_details_undoing() : m.paper_details_undo()}
            </Button>
          )}
          <Button variant="cta" disabled={isUndoing} onClick={gestures.close}>
            {m.paper_details_dismiss()}
          </Button>
        </>,
        gestures.footer,
      )}
    </section>
  );
}
