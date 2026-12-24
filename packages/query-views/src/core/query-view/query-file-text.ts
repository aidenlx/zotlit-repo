import { Data, Option } from "effect";

import type { Machine } from "@zotlit/shared/machine";

export type QueryFileTextState = Data.TaggedEnum<{
  Unread: { readonly error: unknown };
  Reading: { readonly text: string | null };
  Saved: { readonly text: string };
  Typing: { readonly text: string; readonly readAfterWrite: boolean };
  Writing: { readonly text: string; readonly readAfterWrite: boolean };
  WritingOlder: {
    readonly text: string;
    readonly writeNext: boolean;
    readonly readAfterWrite: boolean;
  };
  SaveFailed: { readonly text: string };
}>;
export const QueryFileTextState = Data.taggedEnum<QueryFileTextState>();

export type QueryFileTextEvent = Data.TaggedEnum<{
  ViewOpened: object;
  FileMayHaveChanged: object;
  ReadLanded: { readonly text: string };
  ReadFailed: { readonly error: unknown };
  Given: { readonly text: string };
  Edited: { readonly text: string; readonly typed: boolean };
  SaveDue: object;
  WriteDone: object;
  WriteFailed: object;
}>;
export const QueryFileTextEvent = Data.taggedEnum<QueryFileTextEvent>();

const { Unread, Reading, Saved, Typing, Writing, WritingOlder, SaveFailed } =
  QueryFileTextState;

export const textOf = (state: QueryFileTextState): string | null =>
  state._tag === "Unread" ? null : state.text;

export const isTyping = (state: QueryFileTextState): boolean =>
  state._tag === "Typing" ||
  (state._tag === "WritingOlder" && !state.writeNext);

export const hasUnsavedText = (state: QueryFileTextState): boolean =>
  state._tag !== "Unread" && state._tag !== "Reading" && state._tag !== "Saved";

function fileMayHaveChanged(state: QueryFileTextState): QueryFileTextState {
  switch (state._tag) {
    case "Unread":
      return Reading({ text: null });
    case "Reading":
      return state;
    case "Saved":
    case "SaveFailed":
      return Reading({ text: state.text });
    default:
      return { ...state, readAfterWrite: true };
  }
}

function edited(
  state: QueryFileTextState,
  { text, typed }: { readonly text: string; readonly typed: boolean },
): Option.Option<QueryFileTextState> {
  if (textOf(state) === null) return Option.none();
  const readAfterWrite =
    state._tag === "Reading" ||
    ("readAfterWrite" in state && state.readAfterWrite);
  if (state._tag === "Writing" || state._tag === "WritingOlder")
    return Option.some(
      WritingOlder({ text, writeNext: !typed, readAfterWrite }),
    );
  return Option.some((typed ? Typing : Writing)({ text, readAfterWrite }));
}

function saveDue(state: QueryFileTextState): Option.Option<QueryFileTextState> {
  if (state._tag === "Typing")
    return Option.some(
      Writing({ text: state.text, readAfterWrite: state.readAfterWrite }),
    );
  if (state._tag === "WritingOlder")
    return Option.some({ ...state, writeNext: true });
  if (state._tag === "SaveFailed")
    return Option.some(Writing({ text: state.text, readAfterWrite: false }));
  return Option.none();
}

function writeDone(
  state: QueryFileTextState,
): Option.Option<QueryFileTextState> {
  if (state._tag === "WritingOlder") return Option.some(newerText(state));
  if (state._tag !== "Writing") return Option.none();
  const { text, readAfterWrite } = state;
  return Option.some(readAfterWrite ? Reading({ text }) : Saved({ text }));
}

function writeFailed(
  state: QueryFileTextState,
): Option.Option<QueryFileTextState> {
  if (state._tag === "WritingOlder") return Option.some(newerText(state));
  if (state._tag !== "Writing") return Option.none();
  return Option.some(SaveFailed({ text: state.text }));
}

function newerText({
  text,
  writeNext,
  readAfterWrite,
}: Extract<
  QueryFileTextState,
  { readonly _tag: "WritingOlder" }
>): QueryFileTextState {
  return (writeNext ? Writing : Typing)({ text, readAfterWrite });
}

export function transition(
  state: QueryFileTextState,
  event: QueryFileTextEvent,
): Option.Option<QueryFileTextState> {
  switch (event._tag) {
    case "ViewOpened":
      return state._tag === "Unread"
        ? Option.some(Reading({ text: null }))
        : Option.none();
    case "FileMayHaveChanged":
      return Option.some(fileMayHaveChanged(state));
    case "ReadLanded":
      return state._tag === "Reading"
        ? Option.some(Saved({ text: event.text }))
        : Option.none();
    case "ReadFailed":
      if (state._tag !== "Reading") return Option.none();
      return Option.some(
        state.text === null
          ? Unread({ error: event.error })
          : Saved({ text: state.text }),
      );
    case "Given":
      if (state._tag === "Reading") return Option.none();
      return Option.some(
        state._tag === "Unread"
          ? Saved({ text: event.text })
          : { ...state, text: event.text },
      );
    case "Edited":
      return edited(state, event);
    case "SaveDue":
      return saveDue(state);
    case "WriteDone":
      return writeDone(state);
    case "WriteFailed":
      return writeFailed(state);
  }
}

export const QueryFileTextMachine: Machine<
  QueryFileTextState,
  QueryFileTextEvent
> = {
  name: "QueryFile.text",
  initial: Unread({ error: null }),
  transition,
};
