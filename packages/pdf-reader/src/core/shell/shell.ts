import type { ReaderHost } from "#/core/host.ts";
import type { ShellEvent } from "#/core/shell/machine.ts";
import type { ToolInHand } from "#/core/shell/removal.ts";
import type { ListWish, ShellState, Size } from "#/core/shell/state.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";
import type { ReaderPlace, PutDownRequest } from "#/core/types.ts";

import { scheduleBrowserTask } from "#/core/internal/scheduler.ts";
import { step } from "#/core/shell/machine.ts";
import { eventsOfRemoval, isSameTool } from "#/core/shell/removal.ts";
import { backPlace, hidesHostBars, shellAt } from "#/core/shell/state.ts";

interface ShellOptions {
  readonly host: Pick<
    ReaderHost,
    "platform" | "holdBack" | "history" | "hideBars"
  >;
  readonly atoms: ReaderAtoms;
  readonly list: ListWish | undefined;
  readonly size: Size | null;
  readonly dropSelection: () => void;
  readonly restore: (source: ReaderPlace) => void;
  readonly stepped: () => void;
}

export class Shell implements Disposable {
  readonly #options: ShellOptions;
  readonly #stopRegistry: () => void;
  #cancelForm: (() => void) | null = null;
  #releaseBack: (() => void) | null = null;
  #bars: Disposable | undefined;

  constructor(options: ShellOptions) {
    this.#options = options;
    const { host, atoms, list, size } = options;
    const start = shellAt(host.platform.phone ? "phone" : "tight", list);
    atoms.write(atoms.shellAtom, step(start, { type: "resize", size }).state);
    if (hidesHostBars(this.state)) this.#bars = host.hideBars?.();
    this.#stopRegistry = atoms.contributed.subscribe((after, before) => {
      const { registry, justMadeAtom } = atoms;
      const inUse = {
        hand: this.#hand,
        hasJustMade: registry.get(justMadeAtom) !== null,
      };
      for (const event of eventsOfRemoval(before, after, inUse))
        this.send(event);
    });
  }

  get state(): ShellState {
    const { registry, shellAtom } = this.#options.atoms;
    return registry.get(shellAtom);
  }

  get #hand(): ToolInHand | null {
    const { registry, handAtom } = this.#options.atoms;
    return registry.get(handAtom);
  }

  send(event: ShellEvent): boolean {
    const { atoms, dropSelection, stepped } = this.#options;
    const { state, effects } = step(this.state, event);
    if (state === this.state) return false;
    atoms.write(atoms.shellAtom, state);
    for (const effect of effects) {
      const { kind } = effect;
      if (kind === "drop-selection") dropSelection();
      if (kind === "follow-form") this.#followForm();
      if (kind === "history-back") {
        const { host, restore } = this.#options;
        if (host.history) host.history.back();
        else restore(effect.source);
      }
      if (kind === "host-bars") {
        this.#bars?.[Symbol.dispose]();
        this.#bars = effect.hidden
          ? this.#options.host.hideBars?.()
          : undefined;
      }
    }
    if (this.state.tool === "off") this.#give(null);
    this.#followBack();
    stepped();
    return true;
  }

  takeIfOffered(tool: ToolInHand): boolean {
    if (this.state.tool === "off") this.send({ type: "press-tools" });
    if (this.state.tool === "off") return false;
    if (!isSameTool(this.#hand, tool)) this.#give(tool);
    return true;
  }

  putDownAsked({ extension, toolIds }: PutDownRequest): void {
    const hand = this.#hand;
    if (hand?.extension === extension && toolIds.includes(hand.id))
      this.send({ type: "tool-goes" });
  }

  [Symbol.dispose](): void {
    this.#stopRegistry();
    this.#cancelForm?.();
    this.#releaseBack?.();
    this.#bars?.[Symbol.dispose]();
  }

  #give(tool: ToolInHand | null): void {
    const { atoms } = this.#options;
    const before = this.#hand;
    atoms.write(atoms.handAtom, tool);
    if (before) this.#tell(before, false);
    if (tool) this.#tell(tool, true);
  }

  #tell({ extension, id }: ToolInHand, on: boolean): void {
    for (const offer of this.#options.atoms.contributed.get().tools)
      if (offer.extension === extension)
        offer.value.find((tool) => tool.id === id)?.held(on);
  }

  #followForm(): void {
    this.#cancelForm?.();
    this.#cancelForm = scheduleBrowserTask(
      () => void this.send({ type: "form-follows" }),
    );
  }

  #followBack(): void {
    const closes = step(this.state, { type: "escape" }).state !== this.state;
    const takes =
      closes || (this.state.front && backPlace(this.state) !== null);
    if (takes === (this.#releaseBack !== null)) return;
    this.#releaseBack?.();
    this.#releaseBack = takes
      ? this.#options.host.holdBack(() => {
          if (!this.send({ type: "escape" })) this.send({ type: "go-back" });
        })
      : null;
  }
}
