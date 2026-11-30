import { Cause, Effect, Fiber, Option } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import type {
  ViewRegistryHandle,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";
import { answerOf, makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { SettingsPersistenceError } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import type { LibraryViewDocument } from "./document.ts";
import {
  DEFAULT_LIBRARY_VIEW_DOCUMENT,
  parseLibraryViewDocument,
  serializeLibraryViewDocument,
  withText,
} from "./document.ts";

import { readOnView } from "#obsidian/library/model.ts";

const savedDocumentAtom = viewRuntime.atom(
  Effect.gen(function* () {
    return parseLibraryViewDocument(
      (yield* (yield* PluginSettings).current)["library.document"],
    );
  }),
);

const updateDocumentCommand = viewRuntime.fn(
  (doc: LibraryViewDocument) =>
    PluginSettings.use((settings) =>
      settings.update({
        "library.document": serializeLibraryViewDocument(doc),
      }),
    ),
  { concurrent: true },
);

// PluginSettings.flush is uninterruptible, so the save waits on a detached
// fork of it: a close interrupts the wait, and the write that has started
// finishes on its own.
const flushDocument = Effect.andThen(
  Effect.yieldNow,
  PluginSettings.use((settings) =>
    Effect.flatMap(Effect.forkDetach(settings.flush), (fiber) =>
      Fiber.join(fiber),
    ),
  ),
);

export class LibraryViewStorage {
  readonly model = {
    document: Atom.make(DEFAULT_LIBRARY_VIEW_DOCUMENT),
    save: Atom.make<{ readonly document: LibraryViewDocument } | null>(null),
  };
  readonly #registry;
  readonly #toolbar;
  #release: (() => void) | null;
  #runner: ViewRunner | null = null;
  #taken: string | null = null;

  constructor(registry: ViewRegistryHandle, toolbar: () => string | null) {
    this.#registry = registry;
    this.#toolbar = toolbar;
    this.#release = this.#hold();
  }

  #hold(): () => void {
    const runner = makeViewRunner(this.#registry);
    this.#runner = runner;
    const releases = [
      () => {
        this.#runner = null;
        runner[Symbol.dispose]();
      },
      this.#registry.mount(this.model.document),
      this.#registry.mount(this.model.save),
      this.#registry.mount(savedDocumentAtom),
      this.#registry.mount(updateDocumentCommand),
      this.#registry.subscribe(this.model.save, (doc) => {
        if (doc) this.#registry.set(updateDocumentCommand, doc.document);
      }),
    ];
    return () => {
      for (const release of releases) release();
    };
  }

  async load(): Promise<boolean> {
    this.#release ??= this.#hold();
    this.#registry.refresh(savedDocumentAtom);
    const runner = this.#runner!;
    if (!(await readOnView(runner.run, this.#registry, savedDocumentAtom)))
      return false;
    const saved = Option.getOrElse(
      AsyncResult.value(this.#registry.get(savedDocumentAtom)),
      () => DEFAULT_LIBRARY_VIEW_DOCUMENT,
    );
    this.#registry.set(this.model.document, saved);
    this.#taken = this.#toolbar();
    return true;
  }

  document(): LibraryViewDocument {
    const text = this.#toolbar();
    if (text !== null && text !== this.#taken) {
      this.#registry.update(this.model.document, (doc) => withText(doc, text));
      this.#taken = text;
    }
    return this.#registry.get(this.model.document);
  }

  set(change: (doc: LibraryViewDocument) => LibraryViewDocument): void {
    this.#registry.set(this.model.document, change(this.document()));
  }

  /** Hands the document to the settings at once; the Effect waits for the write. */
  write(): Effect.Effect<void, SettingsPersistenceError, ViewServices> {
    this.#registry.set(this.model.save, { document: this.document() });
    return flushDocument;
  }

  /** Applies the change and saves the document; a failed save logs `failed`. */
  keep(
    failed: string,
    change?: (doc: LibraryViewDocument) => LibraryViewDocument,
  ): Effect.Effect<void, never, ViewServices> {
    if (change) this.set(change);
    return this.write().pipe(
      recover(
        (cause) =>
          Effect.logWarning(failed).pipe(
            Effect.annotateLogs({ error: Cause.squash(cause) }),
            withLogCategory("library-view"),
          ),
        Effect.void,
      ),
    );
  }

  async save(): Promise<void> {
    const writing = this.write();
    if (!this.#runner) return;
    await answerOf(this.#runner.run(writing), undefined);
  }

  change(
    change: (doc: LibraryViewDocument) => LibraryViewDocument,
  ): Promise<void> {
    this.set(change);
    return this.save();
  }

  close(): void {
    this.#release?.();
    this.#release = null;
  }
}
