import type {
  Contributed,
  Drawn,
  DrawnContributions,
  MadeMark,
  ReaderColor,
} from "#/core/extensions/contribution.ts";
import type { MenuItem, ReaderHost } from "#/core/host.ts";
import type {
  Chosen,
  PlacedWords,
  SelectionFeeder,
} from "#/core/selection/model.ts";
import type { TextSpan } from "#/core/selection/span.ts";
import type { Shell } from "#/core/shell/shell.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";

import { composing } from "@zotlit/ui/ime.ts";

import { isChosen } from "#/core/selection/model.ts";
import { isSmall } from "#/core/shell/state.ts";

const COPIED_MS = 2000;
const TEXT_ENTRY = "input, textarea, select, [contenteditable]";
const OWN_ENTER = "button, a, summary, [role='button'], .annotationLayer > *";

export type Marks = DrawnContributions["selection"]["marks"];
type ReadyMarks = Extract<Marks, { readonly kind: "ready" }>;
export type WordAction = DrawnContributions["selection"]["actions"][number];

export interface JustMade {
  readonly words: PlacedWords;
  readonly color: ReaderColor;
  readonly mark: Promise<Drawn<MadeMark> | null>;
}

export const marksOf = ({ selection }: Contributed): Marks | null =>
  selection[0]?.value.marks ?? null;

const actionsOf = ({ selection }: Contributed): readonly WordAction[] =>
  selection.flatMap(({ value }) => value.actions);

interface StepsOptions {
  readonly host: Pick<ReaderHost, "copy" | "t">;
  readonly atoms: ReaderAtoms;
  readonly shell: Shell;
  readonly feeder: () => SelectionFeeder;
  readonly window: () => Window;
  readonly searchFor: (words: string) => void;
  readonly openMenu: (
    words: PlacedWords,
    at: HTMLElement,
    first: readonly MenuItem[],
  ) => void;
}

export class WordSteps implements Disposable {
  readonly #options: StepsOptions;
  #stopCopied = () => {};

  constructor(options: StepsOptions) {
    this.#options = options;
  }

  get #chosen(): Chosen | null {
    const { registry, chosenAtom } = this.#options.atoms;
    const chosen = registry.get(chosenAtom);
    return isChosen(chosen) ? chosen : null;
  }

  get #placed(): PlacedWords | null {
    const chosen = this.#chosen;
    return chosen?.span ? chosen : null;
  }

  get #widerSentence(): TextSpan | null {
    const { registry, widerSentenceAtom } = this.#options.atoms;
    return registry.get(widerSentenceAtom);
  }

  get #made(): JustMade | null {
    const { registry, justMadeAtom } = this.#options.atoms;
    return registry.get(justMadeAtom);
  }

  get #ready(): ReadyMarks | null {
    const marks = marksOf(this.#options.atoms.contributed.get());
    return marks?.kind === "ready" ? marks : null;
  }

  mark(color?: ReaderColor): void {
    const words = this.#placed;
    const marks = this.#ready;
    if (!words || !marks) return;
    const { atoms, shell } = this.#options;
    const taken = color ?? marks.color;
    const mark = marks.mark(words.selected, taken);
    const made: JustMade = { words, color: taken, mark };
    if (isSmall(shell.state)) atoms.write(atoms.justMadeAtom, made);
    shell.send({ type: "pick-color" });
    void mark.then((answer) => {
      if (answer) return;
      if (this.#made === made) shell.send({ type: "card-goes" });
      this.#giveBack(words);
    });
  }

  #run(action: WordAction, words: PlacedWords): void {
    const done = action.run(words.selected);
    this.#options.shell.send({ type: "close-strip" });
    void done.then((isDone) => isDone || this.#giveBack(words));
  }

  #giveBack({ span }: PlacedWords): void {
    const { shell, feeder } = this.#options;
    if (shell.state.surface === "none" && !this.#chosen) feeder().choose(span);
  }

  recolor(color: ReaderColor): void {
    const made = this.#made;
    if (!made) return;
    const { atoms } = this.#options;
    atoms.write(atoms.justMadeAtom, { ...made, color });
    void made.mark.then((mark) => mark?.recolor(color));
  }

  comment(): void {
    const made = this.#made;
    if (made) {
      void made.mark.then((mark) => mark?.comment());
      this.close();
      return;
    }
    const words = this.#placed;
    const marks = this.#ready;
    if (!words || !marks) return;
    marks.comment(words.selected);
    this.#options.shell.send({ type: "close-strip" });
  }

  async copy(): Promise<void> {
    const words = this.#made?.words ?? this.#chosen;
    if (!words) return;
    const { host, atoms, shell } = this.#options;
    const window = this.#options.window();
    await host.copy(words.selected.text);
    const { surface } = shell.state;
    if (surface !== "strip" && !this.#made) return;
    this.#stopCopied();
    atoms.write(atoms.copiedAtom, words.selected);
    shell.send({ type: "copy-words" });
    const copied = window.setTimeout(() => {
      atoms.write(atoms.copiedAtom, null);
      shell.send({ type: "message-ends" });
    }, COPIED_MS);
    this.#stopCopied = () => window.clearTimeout(copied);
  }

  takeSentence(): void {
    const sentence = this.#widerSentence;
    if (sentence) this.#options.feeder().choose(sentence);
  }

  openMore(at: HTMLElement): void {
    const made = this.#made;
    const words = made?.words ?? this.#placed;
    if (!words) return;
    const { host, atoms, shell, openMenu, searchFor } = this.#options;
    const actions = made ? [] : actionsOf(atoms.contributed.get());
    const first = actions.map((action): MenuItem => {
      const { id, icon, name, blocked } = action;
      return {
        id,
        section: "action",
        icon,
        title: blocked === null ? name : `${name} (${blocked})`,
        disabled: blocked !== null,
        run: () => this.#run(action, words),
      };
    });
    if (isSmall(shell.state) && this.#widerSentence)
      first.unshift({
        id: "whole-sentence",
        section: "action",
        icon: "lucide-text-select",
        title: host.t("pdf_reader_selection_sentence"),
        run: () => this.takeSentence(),
      });
    first.push({
      id: "search-words",
      section: "action",
      icon: "lucide-search",
      title: host.t("pdf_reader_search_these_words"),
      run: () => searchFor(words.selected.text),
    });
    openMenu(words, at, first);
  }

  close(): void {
    this.#options.shell.send({
      type: this.#made ? "close-card" : "close-strip",
    });
  }

  shellStepped(): void {
    const { atoms, shell } = this.#options;
    const { surface } = shell.state;
    if (surface !== "card") atoms.write(atoms.justMadeAtom, null);
    if (surface !== "said" && surface !== "card")
      atoms.write(atoms.copiedAtom, null);
  }

  key(event: KeyboardEvent): boolean {
    const { altKey, ctrlKey, metaKey, shiftKey } = event;
    if (altKey || ctrlKey || metaKey || shiftKey || composing(event))
      return false;
    const target = event.target as Element;
    const words = this.#placed;
    if (
      this.#options.shell.state.surface !== "strip" ||
      !words ||
      target.closest(TEXT_ENTRY)
    )
      return false;
    const step = this.#stepOf(event.key.toLowerCase(), target, words);
    if (step && !event.repeat) step();
    return step !== null;
  }

  #stepOf(
    key: string,
    target: Element,
    words: PlacedWords,
  ): (() => void) | null {
    const action = actionsOf(this.#options.atoms.contributed.get()).find(
      (one) => one.key === key && one.blocked === null,
    );
    if (action) return () => this.#run(action, words);
    const marks = this.#ready;
    if (!marks) return null;
    const color = /^[1-8]$/u.test(key) ? marks.colors[Number(key) - 1] : null;
    if (color || key === "h") return () => this.mark(color ?? undefined);
    return key === "c" || (key === "enter" && !target.closest(OWN_ENTER))
      ? () => this.comment()
      : null;
  }

  [Symbol.dispose](): void {
    this.#stopCopied();
  }
}
