import type { Effect, Option, Stream } from "effect";
import { Context } from "effect";
import type { Component } from "obsidian";

import type {
  ViewRegistryHandle,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRun } from "@zotlit/obsidian-kit/view-runner.ts";

export interface LibraryWelcomeHost {
  registry: ViewRegistryHandle;
  run: ViewRun;
  el: HTMLElement;
  searchLibrary: () => void;
}

export interface LibraryWelcome extends Component {
  readonly el: HTMLElement;
  readonly shown: boolean;
  readonly known: boolean;
  readonly whenDecided: Effect.Effect<boolean>;
  subscribeShown(listener: (shown: boolean) => void): () => void;
  request(): void;
  dismiss(): void;
}

export type OpenLibraryWelcome = (host: LibraryWelcomeHost) => LibraryWelcome;

export type LibraryRecovery =
  | {
      readonly kind: "locate-zotero";
      readonly locate: Effect.Effect<void, never, ViewServices>;
    }
  | {
      readonly kind: "online-library";
      readonly status: Stream.Stream<string>;
    };

export class LibraryViewHost extends Context.Service<
  LibraryViewHost,
  {
    readonly welcome: Option.Option<OpenLibraryWelcome>;
    readonly recovery: LibraryRecovery;
  }
>()("zotlit/library-view/LibraryViewHost") {}
