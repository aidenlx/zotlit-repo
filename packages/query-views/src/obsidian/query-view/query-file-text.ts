import type { QueryFileTextState } from "#core/query-view/query-file-text.ts";
import { Effect, Option } from "effect";

import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { run } from "@zotlit/shared/machine";

import {
  hasUnsavedText,
  isTyping,
  QueryFileTextEvent,
  QueryFileTextMachine,
  textOf,
} from "#core/query-view/query-file-text.ts";

const runSync = Effect.runSyncWith(logServices);

export const SAVE_DELAY_MS = 500;

export interface QueryFileStorage {
  read?: () => Promise<string>;
  write: (text: string) => void | Promise<void>;
  canWrite?: () => boolean;
  /** Only the next edit writes again after a failed write, not a later `flush`. Without it, the close of the view tries the same text again. */
  failsForGood?: boolean;
}

export interface QueryFileTextFollower {
  textChanged: () => void;
  saveFailed: (failed: boolean) => void;
}

export class QueryFileText {
  readonly #storage: QueryFileStorage;
  readonly #machine = runSync(run(QueryFileTextMachine));
  readonly #followers = new Set<QueryFileTextFollower>();
  #typing: { win: Window; timer: number } | null = null;
  #reads = 0;
  #reading: Promise<void> = Promise.resolve();
  #writing: Promise<void> = Promise.resolve();

  constructor(storage: QueryFileStorage) {
    this.#storage = storage;
  }

  get #state(): QueryFileTextState {
    return runSync(this.#machine.state);
  }

  get text(): string | null {
    return textOf(this.#state);
  }

  get canWrite(): boolean {
    return this.#storage.canWrite?.() ?? true;
  }

  get hasUnsavedText(): boolean {
    return hasUnsavedText(this.#state);
  }

  follow(follower: QueryFileTextFollower): () => void {
    this.#followers.add(follower);
    if (this.#state._tag === "SaveFailed") follower.saveFailed(true);
    return () => this.#followers.delete(follower);
  }

  async load(): Promise<void> {
    this.#send(QueryFileTextEvent.ViewOpened());
    while (this.text === null) {
      await this.#reading;
      const state = this.#state;
      if (state._tag === "Unread") throw state.error;
    }
  }

  fileMayHaveChanged(): void {
    this.#send(QueryFileTextEvent.FileMayHaveChanged());
  }

  fileDeleted(): void {
    void this.flush();
    this.#tellSaveFailed(true);
  }

  give(text: string): void {
    this.#send(QueryFileTextEvent.Given({ text }));
  }

  edit(text: string, typedIn: Window | "draft" | null): void {
    this.#stopTimer();
    this.#startWrite(
      QueryFileTextEvent.Edited({ text, typed: typedIn !== null }),
    );
    if (typedIn === null || typedIn === "draft") return;
    const timer = typedIn.setTimeout(() => void this.flush(), SAVE_DELAY_MS);
    this.#typing = { win: typedIn, timer };
  }

  flush(): Promise<void> {
    if (this.#state._tag === "SaveFailed" && this.#storage.failsForGood)
      return this.#writing;
    this.#stopTimer();
    this.#startWrite(QueryFileTextEvent.SaveDue());
    return this.#writing;
  }

  #stopTimer(): void {
    this.#typing?.win.clearTimeout(this.#typing.timer);
    this.#typing = null;
  }

  #send(event: QueryFileTextEvent): boolean {
    const sent = runSync(Effect.option(this.#machine.send(event)));
    if (Option.isNone(sent)) return false;
    const state = sent.value;
    if (state._tag === "Reading") this.#reading = this.#read();
    if (!isTyping(state))
      for (const follower of this.#followers) follower.textChanged();
    return true;
  }

  #tellSaveFailed(failed: boolean): void {
    for (const follower of this.#followers) follower.saveFailed(failed);
  }

  async #read(): Promise<void> {
    const read = ++this.#reads;
    let event: QueryFileTextEvent;
    try {
      event = QueryFileTextEvent.ReadLanded({
        text: await this.#storage.read!(),
      });
    } catch (error) {
      warn("A Query View could not read its file", error);
      event = QueryFileTextEvent.ReadFailed({ error });
    }
    if (read !== this.#reads) return;
    if (this.#send(event) && event._tag === "ReadLanded")
      this.#tellSaveFailed(false);
  }

  #startWrite(event: QueryFileTextEvent): void {
    if (this.#send(event) && this.#state._tag === "Writing")
      this.#writing = this.#write();
  }

  async #write(): Promise<void> {
    let state = this.#state;
    while (state._tag === "Writing") {
      let saved = this.canWrite;
      if (saved)
        try {
          await this.#storage.write(state.text);
        } catch (error) {
          saved = false;
          warn("A Query View could not save its file", error);
        }
      this.#send(
        saved
          ? QueryFileTextEvent.WriteDone()
          : QueryFileTextEvent.WriteFailed(),
      );
      state = this.#state;
      if (state._tag !== "Writing" && state._tag !== "Typing")
        this.#tellSaveFailed(!saved);
    }
  }
}

function warn(message: string, error: unknown): void {
  runSync(
    Effect.logWarning(message).pipe(
      Effect.annotateLogs({ error }),
      withLogCategory("views", "query-view"),
    ),
  );
}
