import type { Effect, Option, Stream } from "effect";
import { Context } from "effect";
import type { Component } from "obsidian";

import type {
  ViewRegistryHandle,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRun } from "@zotlit/obsidian-kit/view-runner.ts";
import type { LibrarySync } from "@zotlit/plugin-services/obsidian/library-source/sync-action.ts";
import type { OnDeviceFiles } from "@zotlit/query-views/core/query-view/on-device.ts";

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
    readonly onDevice: Option.Option<OnDeviceFiles>;
    /** Present where the library source of this device is the online library. */
    readonly sync: Option.Option<LibrarySync>;
  }
>()("zotlit/library-view/LibraryViewHost") {}
