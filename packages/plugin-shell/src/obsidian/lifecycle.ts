import { Plugin } from "obsidian";

import { releaseKeyDescription } from "#core/release-key.ts";

export const PREVIOUS_RELEASE_WAIT_MS = 10_000;

const releaseKey = (id: string) => Symbol.for(releaseKeyDescription(id));

/**
 * Obsidian can create a new instance while the previous one still acquires or
 * closes resources, and it evaluates the bundle again on each load. The release
 * promise of an instance therefore lives on the App, under a `Symbol.for` key of
 * the plugin.
 */
export class UnloadAwarePlugin extends Plugin {
  #unloaded = false;
  #released?: Promise<void>;

  get unloaded(): boolean {
    return this.#unloaded;
  }

  async waitForPreviousAndHoldRelease(
    stack: AsyncDisposableStack,
  ): Promise<boolean> {
    const { promise, resolve } = Promise.withResolvers<void>();
    // First on the stack, so that it runs last: the command cleanup, CLI names and
    // listener of this instance end before the next instance starts.
    stack.defer(resolve);
    this.#released = promise;
    const previous: unknown = Reflect.get(
      this.app,
      releaseKey(this.manifest.id),
    );
    if (!(previous instanceof Promise)) return false;
    let timer: number | undefined;
    const timedOut = await Promise.race([
      previous.then(() => false),
      new Promise<boolean>((resolveTimeout) => {
        // The main window's timer, because this wait is for the whole plugin. The
        // start then goes on, to recover from a stalled disposal.
        timer = window.setTimeout(
          () => resolveTimeout(true),
          PREVIOUS_RELEASE_WAIT_MS,
        );
      }),
    ]);
    window.clearTimeout(timer);
    return timedOut;
  }

  override register(...[callback]: Parameters<Plugin["register"]>): void {
    // Obsidian drains the registered callbacks once.
    if (this.#unloaded) callback();
    else super.register(callback);
  }

  override unload(): void {
    // Before Obsidian's cleanup, which can throw.
    this.#unloaded = true;
    // An instance that unloads before it waits leaves the preceding release in place.
    if (this.#released)
      Reflect.set(this.app, releaseKey(this.manifest.id), this.#released);
    super.unload();
  }
}
