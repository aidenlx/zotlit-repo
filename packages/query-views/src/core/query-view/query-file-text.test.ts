import { Option } from "effect";
import { describe, expect, it } from "vitest";

import { replay } from "@zotlit/shared/machine/replay";

import {
  isTyping,
  QueryFileTextEvent,
  QueryFileTextMachine,
  QueryFileTextState,
  transition,
} from "./query-file-text.ts";

const {
  ViewOpened,
  FileMayHaveChanged,
  ReadLanded,
  ReadFailed,
  Given,
  Edited,
  SaveDue,
  WriteDone,
  WriteFailed,
} = QueryFileTextEvent;
const { Unread, Reading, Saved, Typing, Writing, WritingOlder, SaveFailed } =
  QueryFileTextState;

const OPENED = [ViewOpened(), ReadLanded({ text: "saved" })];
const end = (...events: QueryFileTextEvent[]) =>
  replay(QueryFileTextMachine, [...OPENED, ...events]).at(-1)!;
const edit = (text: string) => Edited({ text, typed: false });
const type = (text: string) => Edited({ text, typed: true });

describe("a read of the file and an edit", () => {
  it("drops a read that began before the edit, and reads again after the write", () => {
    const editing = end(FileMayHaveChanged(), edit("mine"));
    expect(editing).toEqual(Writing({ text: "mine", readAfterWrite: true }));
    expect(
      transition(editing, ReadLanded({ text: "outside" })),
      "the late read brings nothing",
    ).toEqual(Option.none());
    expect(end(FileMayHaveChanged(), edit("mine"), WriteDone())).toEqual(
      Reading({ text: "mine" }),
    );
  });

  it.each([
    ["a write runs", [edit("mine")], [WriteDone()]],
    ["typed text waits", [type("mine")], [SaveDue(), WriteDone()]],
    [
      "a newer edit waits for the write of an older one",
      [edit("older"), edit("mine")],
      [WriteDone(), WriteDone()],
    ],
  ])(
    "starts no read while %s, and reads after the last write",
    (_, busy, writes) => {
      expect(end(...busy, FileMayHaveChanged())._tag).toBe(end(...busy)._tag);
      expect(end(...busy, FileMayHaveChanged(), ...writes)).toEqual(
        Reading({ text: "mine" }),
      );
      expect(end(...busy, ...writes)).toEqual(Saved({ text: "mine" }));
    },
  );

  it("keeps the text on screen when a later read fails, and has no text when the first read fails", () => {
    const error = new Error("busy");
    expect(end(FileMayHaveChanged(), ReadFailed({ error }))).toEqual(
      Saved({ text: "saved" }),
    );
    expect(
      replay(QueryFileTextMachine, [ViewOpened(), ReadFailed({ error })]).at(
        -1,
      ),
    ).toEqual(Unread({ error }));
  });
});

describe("the writes", () => {
  it("writes the last of the edits made while a write runs", () => {
    expect(end(edit("1"), edit("2"), edit("3"), WriteDone())).toEqual(
      Writing({ text: "3", readAfterWrite: false }),
    );
  });

  it("waits for the end of the typing after a write of an older text", () => {
    const typing = end(edit("1"), type("12"));
    expect(typing).toEqual(
      WritingOlder({ text: "12", writeNext: false, readAfterWrite: false }),
    );
    expect(isTyping(typing)).toBe(true);
    expect(end(edit("1"), type("12"), WriteDone())).toEqual(
      Typing({ text: "12", readAfterWrite: false }),
    );
    expect(end(edit("1"), type("12"), SaveDue(), WriteDone())).toEqual(
      Writing({ text: "12", readAfterWrite: false }),
    );
  });

  it("keeps a text that could not be saved, also when the file changed before the failure, and reads after a later change", () => {
    const failed = [edit("mine"), FileMayHaveChanged(), WriteFailed()];
    expect(end(...failed)).toEqual(SaveFailed({ text: "mine" }));
    expect(end(...failed, FileMayHaveChanged())).toEqual(
      Reading({ text: "mine" }),
    );
    expect(
      transition(end(...failed), ViewOpened()),
      "a second view brings no news about the file",
    ).toEqual(Option.none());
    expect(end(...failed, SaveDue()), "a flush tries again").toEqual(
      Writing({ text: "mine", readAfterWrite: false }),
    );
    expect(end(...failed, edit("next"), WriteDone())).toEqual(
      Saved({ text: "next" }),
    );
  });
});

it("takes the text that a host gives, and no edit before there is a text", () => {
  expect(transition(QueryFileTextMachine.initial, edit("mine"))).toEqual(
    Option.none(),
  );
  expect(
    replay(QueryFileTextMachine, [Given({ text: "given" })]).at(-1),
  ).toEqual(Saved({ text: "given" }));
  expect(end(type("mine"), Given({ text: "given" }))).toEqual(
    Typing({ text: "given", readAfterWrite: false }),
  );
});
