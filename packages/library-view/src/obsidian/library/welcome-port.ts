import type { Effect } from "effect";
import type { Component } from "obsidian";

import type { ViewRun } from "@zotlit/obsidian-kit/view-runner.ts";

export interface LibraryWelcomeHost {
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
