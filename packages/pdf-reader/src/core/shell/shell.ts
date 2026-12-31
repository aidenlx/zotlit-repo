import type { ReaderHost } from "#/core/host.ts";
import type { ShellEvent } from "#/core/shell/machine.ts";
import type { ToolInHand } from "#/core/shell/removal.ts";
import type { ShellState } from "#/core/shell/state.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";
import type { PutDownRequest } from "#/core/types.ts";

import { scheduleBrowserTask } from "#/core/internal/scheduler.ts";
import { step } from "#/core/shell/machine.ts";
import { eventsOfRemoval } from "#/core/shell/removal.ts";
import { shellAt } from "#/core/shell/state.ts";

interface ShellOptions {
  readonly host: Pick<ReaderHost, "platform" | "holdBack">;
  readonly atoms: ReaderAtoms;
  readonly dropSelection: () => void;
  /** Runs after each step that changed the state. */
  readonly stepped: () => void;
}

/** Sends the events of the reader to the machine, and runs what a step asks for. */
export class Shell implements Disposable {
  readonly #options: ShellOptions;
  readonly #stopRegistry: () => void;
  #hand: ToolInHand | null = null;
  #cancelForm: (() => void) | null = null;
  #releaseBack: (() => void) | null = null;

  constructor(options: ShellOptions) {
    this.#options = options;
    const { host, atoms } = options;
    atoms.write(
      atoms.shellAtom,
      shellAt(host.platform.phone ? "phone" : "roomy"),
    );
    this.#stopRegistry = atoms.contributed.subscribe((after, before) => {
      for (const event of eventsOfRemoval(before, after, this.#hand))
        this.send(event);
    });
  }

  get state(): ShellState {
    const { registry, shellAtom } = this.#options.atoms;
    return registry.get(shellAtom);
  }

  /** Answers false when nothing changed. Then a key belongs to someone else. */
  send(event: ShellEvent): boolean {
    const { atoms, dropSelection, stepped } = this.#options;
    const { state, effects } = step(this.state, event);
    if (state === this.state) return false;
    atoms.write(atoms.shellAtom, state);
    for (const { kind } of effects) {
      if (kind === "drop-selection") dropSelection();
      if (kind === "follow-form") this.#followForm();
    }
    if (this.state.tool === "off") this.#give(null);
    this.#followBack();
    stepped();
    return true;
  }

  take(tool: ToolInHand): void {
    if (this.state.tool === "off") this.send({ type: "press-tools" });
    if (this.state.tool !== "off") this.#give(tool);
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
  }

  #give(tool: ToolInHand | null): void {
    const before = this.#hand;
    this.#hand = tool;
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
    if (closes === (this.#releaseBack !== null)) return;
    this.#releaseBack?.();
    this.#releaseBack = closes
      ? this.#options.host.holdBack(() => void this.send({ type: "escape" }))
      : null;
  }
}
