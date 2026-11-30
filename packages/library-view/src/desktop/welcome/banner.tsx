import { Component } from "obsidian";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import { ViewRegistryProvider } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRun } from "@zotlit/obsidian-kit/view-runner.ts";

import type { WelcomeActions, WelcomeBannerHost } from "./actions.ts";
import { WelcomeActionsContext } from "./actions.ts";
import {
  dismissWelcomeCommand,
  keepWelcomeCommand,
  openReleaseNoteCommand,
} from "./atoms.ts";
import {
  holdWelcomeModel,
  makeWelcomeModel,
  requestWelcome,
  setConverted,
  WelcomeModelProvider,
} from "./model.ts";
import type { SetupActions } from "./setup-actions.ts";
import { holdSetupCommands } from "./setup-actions.ts";
import { Welcome } from "./Welcome.tsx";

import { readOnView } from "#obsidian/library/model.ts";

export interface WelcomeBannerDeps {
  registry: ViewRegistryHandle;
  run: ViewRun;
  setupActions: SetupActions;
}

export class WelcomeBanner extends Component {
  readonly model = makeWelcomeModel();
  readonly #deps;
  readonly #host;
  readonly el: HTMLElement;
  #release: (() => void) | null;
  #root: Root | null = null;
  #stack: DisposableStack | undefined;
  #decided: PromiseWithResolvers<boolean> | null = null;

  constructor(
    deps: WelcomeBannerDeps,
    host: WelcomeBannerHost,
    el: HTMLElement,
  ) {
    super();
    this.#deps = deps;
    this.#host = host;
    this.el = el;
    this.#release = holdWelcomeModel(deps.registry, this.model);
  }

  request(): void {
    const { registry } = this.#deps;
    registry.set(keepWelcomeCommand, {
      "welcome.dismissed": false,
      "welcome.requested": true,
    });
    registry.update(this.model.session, requestWelcome);
  }

  dismiss(): void {
    const { registry } = this.#deps;
    registry.update(this.model.session, setConverted(false));
    registry.set(dismissWelcomeCommand, undefined);
  }

  get shown(): boolean {
    return this.#deps.registry.get(this.model.shown);
  }
  get known(): boolean {
    return (
      this.shown ||
      this.#deps.registry.get(this.model.state).connection.status !== "checking"
    );
  }
  get decided(): Promise<boolean> {
    if (this.known) return Promise.resolve(this.shown);
    this.#decided ??= Promise.withResolvers();
    return this.#decided.promise;
  }
  #decide(): void {
    this.#decided?.resolve(this.shown);
    this.#decided = null;
  }

  subscribeShown(listener: (shown: boolean) => void): () => void {
    return this.#deps.registry.subscribe(this.model.shown, listener, {
      immediate: true,
    });
  }

  get settled(): Promise<void> {
    const { registry, run } = this.#deps;
    return readOnView(run, registry, this.model.loaded).then(() => {});
  }

  override onload(): void {
    using stack = new DisposableStack();
    const { registry } = this.#deps;
    this.#release ??= holdWelcomeModel(registry, this.model);
    for (const command of [
      keepWelcomeCommand,
      dismissWelcomeCommand,
      openReleaseNoteCommand,
    ])
      stack.defer(registry.mount(command));
    stack.defer(registry.mount(this.model.conversion));
    stack.defer(holdSetupCommands(registry));
    const convert = (retry: boolean) => {
      if (!retry) registry.update(this.model.session, setConverted(true));
      registry.set(this.model.conversion, { retry });
    };
    const actions: WelcomeActions = {
      retryTemplateCleanup: () => convert(true),
      convertLiteratureNoteTemplates: () => convert(false),
      openExternal: (url) => window.open(url),
      dismiss: () => this.dismiss(),
      showSteps: (shown) =>
        registry.set(keepWelcomeCommand, { "welcome.steps-shown": shown }),
      openReleaseNote: () => registry.set(openReleaseNoteCommand, undefined),
      ...this.#deps.setupActions,
      ...this.#host,
    };
    this.#root = createRoot(this.el);
    this.#root.render(
      <ViewRegistryProvider registry={registry}>
        <WelcomeModelProvider value={this.model}>
          <WelcomeActionsContext value={actions}>
            <Welcome />
          </WelcomeActionsContext>
        </WelcomeModelProvider>
      </ViewRegistryProvider>,
    );
    stack.defer(
      registry.subscribe(this.model.state, () => {
        if (this.known) this.#decide();
      }),
    );
    this.#stack = stack.move();
  }

  override onunload(): void {
    this.#decide();
    this.#root?.unmount();
    this.#root = null;
    this.#stack?.dispose();
    this.#stack = undefined;
    this.#release?.();
    this.#release = null;
  }
}
