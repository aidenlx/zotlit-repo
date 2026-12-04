import type { Suggestion } from "#core/language/index.ts";

export const TEMPLATE_HOVER_WAIT_TIME = 300;

export interface TemplateHoverRange {
  readonly from: number;
  readonly to: number;
}

export interface TemplateHoverCard {
  readonly shown: boolean;
  retarget(target: HTMLElement): void;
  render(option: Suggestion): void;
  hide(): void;
  contains(node: Node): boolean;
}

export interface TemplateHoverCandidate {
  readonly target: HTMLElement;
  readonly range: TemplateHoverRange;
  readonly option: Suggestion;
  readonly win: Window;
}

export type OpenTemplateHover = (
  candidate: TemplateHoverCandidate,
  closed: () => void,
) => TemplateHoverCard;

export class TemplateHoverVisit {
  #card: TemplateHoverCard | null = null;
  #target: HTMLElement | null = null;
  #range: TemplateHoverRange | null = null;
  #pending: {
    readonly range: TemplateHoverRange;
    readonly timer: number;
    readonly win: Window;
  } | null = null;
  readonly #open: OpenTemplateHover;

  constructor(open: OpenTemplateHover) {
    this.#open = open;
  }

  get range(): TemplateHoverRange | null {
    return this.#range;
  }

  get active(): boolean {
    return this.#card !== null;
  }

  holds(target: HTMLElement, position: number): boolean {
    return (
      target === this.#target &&
      this.#range !== null &&
      position >= this.#range.from &&
      position <= this.#range.to
    );
  }

  rest(target: HTMLElement | null): void {
    this.#target = target;
    this.#cancelSwap();
  }

  visit(candidate: TemplateHoverCandidate): void {
    const { target, range, option, win } = candidate;
    this.#target = target;
    this.#card?.retarget(target);
    if (sameRange(this.#range, range)) {
      this.#cancelSwap();
      return;
    }
    const card = this.#card;
    if (card?.shown) {
      if (sameRange(this.#pending?.range ?? null, range)) return;
      this.#cancelSwap();
      this.#pending = {
        range,
        win,
        timer: win.setTimeout(() => {
          this.#pending = null;
          this.#range = range;
          card.render(option);
        }, TEMPLATE_HOVER_WAIT_TIME),
      };
      return;
    }
    this.#range = range;
    if (card) {
      card.render(option);
      return;
    }
    let opened: TemplateHoverCard;
    opened = this.#open(candidate, () => this.#closed(opened));
    this.#card = opened;
  }

  leave(relatedTarget: Node | null): void {
    if (relatedTarget && this.#card?.contains(relatedTarget)) return;
    this.close();
  }

  close(): void {
    const card = this.#card;
    this.#card = null;
    this.#target = null;
    this.#range = null;
    this.#cancelSwap();
    card?.hide();
  }

  #closed(card: TemplateHoverCard): void {
    if (this.#card !== card) return;
    this.#card = null;
    this.#target = null;
    this.#range = null;
    this.#cancelSwap();
  }

  #cancelSwap(): void {
    if (!this.#pending) return;
    this.#pending.win.clearTimeout(this.#pending.timer);
    this.#pending = null;
  }
}

function sameRange(
  left: TemplateHoverRange | null,
  right: TemplateHoverRange,
): boolean {
  return left?.from === right.from && left.to === right.to;
}
