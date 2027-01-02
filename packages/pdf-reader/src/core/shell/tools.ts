import type {
  Contributed,
  DrawnContributions,
} from "#/core/extensions/contribution.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { BarPlace } from "#/core/shell/edge.ts";
import type { ToolInHand } from "#/core/shell/removal.ts";
import type { Shell } from "#/core/shell/shell.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";

import {
  readBarPlace,
  readLastTool,
  writeBarPlace,
  writeLastTool,
} from "#/core/persist/settings.ts";
import { isSameTool } from "#/core/shell/removal.ts";

export interface OfferedTool {
  readonly key: ToolInHand;
  readonly tool: DrawnContributions["tools"][number];
}

export interface ToolWords {
  readonly kind: "name" | "held-name" | "reason";
  readonly tool: ToolInHand;
  readonly text: string;
}

export const offeredTools = ({ tools }: Contributed): readonly OfferedTool[] =>
  tools.flatMap(({ extension, value }) =>
    value.map((tool) => ({ key: { extension, id: tool.id }, tool })),
  );

export function nextTool(
  contributed: Contributed,
  last: ToolInHand | null,
): OfferedTool | null {
  const tools = offeredTools(contributed);
  const used = tools.filter(({ key }) => isSameTool(key, last));
  const byChoice = [...used, ...tools];
  return (
    byChoice.find(({ tool }) => tool.blocked === null) ?? byChoice[0] ?? null
  );
}

interface ToolsOptions {
  readonly host: Pick<ReaderHost, "storage">;
  readonly atoms: ReaderAtoms;
  readonly shell: Shell;
}

export class Tools {
  readonly #options: ToolsOptions;

  constructor(options: ToolsOptions) {
    this.#options = options;
    const { host, atoms } = options;
    atoms.write(atoms.lastToolAtom, readLastTool(host));
    const place = readBarPlace(host);
    if (place) atoms.write(atoms.barPlaceAtom, place);
  }

  toggle(): void {
    const { atoms, shell } = this.#options;
    if (shell.state.tool !== "off") {
      shell.send({ type: "close-tool" });
      return;
    }
    const next = atoms.registry.get(atoms.nextToolAtom);
    if (next) this.#take(next);
  }

  take(key: ToolInHand): void {
    const offered = this.#offered().find((it) => isSameTool(it.key, key));
    if (offered) this.#take(offered);
  }

  takeAt(index: number): boolean {
    const offered = this.#offered()[index];
    return offered !== undefined && this.#take(offered);
  }

  tell(words: ToolWords | null): void {
    const { atoms } = this.#options;
    atoms.write(atoms.toolWordsAtom, words);
  }

  setLanding(to: BarPlace): void {
    const { atoms } = this.#options;
    atoms.write(atoms.barPullAtom, to);
  }

  cancelPull(): boolean {
    const { atoms } = this.#options;
    const pulled = atoms.registry.get(atoms.barPullAtom) !== null;
    atoms.write(atoms.barPullAtom, null);
    return pulled;
  }

  place(place: BarPlace): void {
    const { host, atoms } = this.#options;
    atoms.write(atoms.barPullAtom, null);
    atoms.write(atoms.barPlaceAtom, place);
    writeBarPlace(host, place);
  }

  #offered(): readonly OfferedTool[] {
    return offeredTools(this.#options.atoms.contributed.get());
  }

  #take({ key, tool }: OfferedTool): boolean {
    const { host, atoms, shell } = this.#options;
    if (tool.blocked !== null) {
      this.tell({ kind: "reason", tool: key, text: tool.blocked });
      return true;
    }
    const hand = atoms.registry.get(atoms.handAtom);
    if (isSameTool(key, hand)) {
      if (tool.options === null) return true;
      this.tell(null);
      shell.send({ type: "press-tool-again" });
      return true;
    }
    if (!shell.takeIfOffered(key)) return false;
    atoms.write(atoms.lastToolAtom, key);
    writeLastTool(host, key);
    const isPanelOpen = shell.state.tool === "panel";
    if (isPanelOpen && tool.options === null)
      shell.send({ type: "press-tool-again" });
    this.tell(
      isPanelOpen && tool.options
        ? null
        : { kind: "name", tool: key, text: tool.name },
    );
    return true;
  }
}
