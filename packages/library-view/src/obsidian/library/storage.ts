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

const awaitDetached = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(Effect.forkDetach(effect), (fiber) => Fiber.join(fiber));

const flushDocument = Effect.andThen(
  Effect.yieldNow,
  PluginSettings.use((settings) => awaitDetached(settings.flush)),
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

  #requestSave(): void {
    this.#registry.set(this.model.save, { document: this.document() });
  }

  #flush<E>(flushing: Effect.Effect<void, E, ViewServices>): Promise<void> {
    if (!this.#runner) return Promise.resolve();
    return answerOf(this.#runner.run(flushing), undefined);
  }

  keep(
    failureMessage: string,
    change?: (doc: LibraryViewDocument) => LibraryViewDocument,
  ): Promise<void> {
    if (change) this.set(change);
    this.#requestSave();
    return this.#flush(
      flushDocument.pipe(
        recover(
          (cause) =>
            Effect.logWarning(failureMessage).pipe(
              Effect.annotateLogs({ error: Cause.squash(cause) }),
              withLogCategory("library-view"),
            ),
          Effect.void,
        ),
      ),
    );
  }

  save(): Promise<void> {
    this.#requestSave();
    return this.#flush(flushDocument);
  }

  close(): void {
    this.#release?.();
    this.#release = null;
  }
}
