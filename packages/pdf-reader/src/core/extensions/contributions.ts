import type {
  Contributed,
  Contribution,
  ContributionKind,
  Drawn,
  DrawnContributions,
  Offer,
  ReaderAction,
  ReaderContributions,
  ReaderMessage,
  ReadyMarks,
} from "#/core/extensions/contribution.ts";
import type { Fence } from "#/core/extensions/fence.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";
import type { PdfReader, SurfaceKind } from "#/core/types.ts";
import type * as Scope from "effect/Scope";

import { Registration } from "#/core/extensions/registration.ts";

interface ContributionsOptions {
  readonly kind: SurfaceKind;
  readonly atoms: ReaderAtoms;
  /** Closes with the open document. */
  readonly documentScope: () => Scope.Scope | null;
}

export const DEFAULT_KINDS: readonly SurfaceKind[] = ["view"];

const INERT: Contribution<unknown> = {
  replace: () => {},
  [Symbol.dispose]: () => {},
};

/** The registries of one reader. A view reads what they hold from `contributedAtom`. */
export class Contributions implements Disposable {
  readonly #options: ContributionsOptions;
  readonly #registrations = new Set<Registration>();

  constructor(options: ContributionsOptions) {
    this.#options = options;
  }

  /** The `contribute` of one extension, or of the reader itself. */
  by(fence: Fence): PdfReader["contribute"] {
    return (kind, value, { kinds = DEFAULT_KINDS } = {}) =>
      fence.live && kinds.includes(this.#options.kind)
        ? this.#register(fence, kind, value)
        : INERT;
  }

  /** Takes back all that came with this fence. */
  release(fence: Fence): void {
    for (const own of [...this.#registrations].reverse())
      if (own.fence === fence) own.end();
  }

  windowMigrated(): void {
    for (const own of this.#registrations) own.windowMigrated();
  }

  [Symbol.dispose](): void {
    for (const own of [...this.#registrations].reverse()) own.end();
  }

  #register<K extends ContributionKind>(
    fence: Fence,
    kind: K,
    value: ReaderContributions[K],
  ): Contribution<ReaderContributions[K]> {
    const { extension } = fence;
    const own = new Registration({
      fence,
      kind,
      documentScope: this.#options.documentScope,
      onEnd: () => {
        this.#registrations.delete(own);
        this.#update(kind, (offers) => offers.filter((it) => it !== offer));
      },
    });
    let offer: Offer<K> = { extension, value: DRAW[kind](value, own) };
    const earlierCards = kind === "card" ? this.#contributed.card : [];
    this.#registrations.add(own);
    this.#update(kind, (offers) => [...offers, offer]);
    for (const card of earlierCards) card.value.closed();
    return {
      replace: (next) => {
        if (!own.live) return;
        const last = offer;
        own.renew(() => {
          offer = { extension, value: DRAW[kind](next, own) };
          this.#update(kind, (offers) =>
            offers.map((it) => (it === last ? offer : it)),
          );
        });
      },
      [Symbol.dispose]: () => own.end(),
    };
  }

  get #contributed(): Contributed {
    const { registry, contributedAtom } = this.#options.atoms;
    return registry.get(contributedAtom);
  }

  #update<K extends ContributionKind>(
    kind: K,
    change: (offers: readonly Offer<K>[]) => readonly Offer<K>[],
  ): void {
    const { atoms } = this.#options;
    const contributed = this.#contributed;
    atoms.write(atoms.contributedAtom, {
      ...contributed,
      [kind]: change(contributed[kind]),
    });
  }
}

type Draw<K extends ContributionKind> = (
  value: ReaderContributions[K],
  own: Registration,
) => DrawnContributions[K];

const drawActions = (
  actions: readonly ReaderAction[],
  own: Registration,
): Drawn<readonly ReaderAction[]> =>
  actions.map((action) => ({
    ...action,
    run: (from) => own.run("run", () => action.run(from)),
  }));

const drawMessage = (
  { text, action }: ReaderMessage,
  own: Registration,
): Drawn<ReaderMessage> => ({
  text,
  action: action && {
    name: action.name,
    run: () => own.run("message", () => action.run()),
  },
});

const drawMade = (
  made: NonNullable<ReadyMarks["made"]>,
  own: Registration,
): Drawn<ReadyMarks["made"]> => ({
  color: made.color,
  recolor: (color) => own.run("recolor", () => made.recolor(color)),
});

const DRAW: { readonly [K in ContributionKind]: Draw<K> } = {
  tools: (tools, own) =>
    tools.map((tool) => ({
      ...tool,
      options: tool.options && own.node(tool.options),
      press: (on) => own.run("press", () => tool.press(on)),
    })),
  commands: drawActions,
  "view-actions": drawActions,
  "display-settings": (settings, own) =>
    settings.map((setting) => ({
      ...setting,
      set: (value) => own.run("set", () => setting.set(value)),
    })),
  selection: ({ marks, actions }, own) => ({
    marks:
      marks.kind === "blocked"
        ? { kind: "blocked", reason: drawMessage(marks.reason, own) }
        : {
            ...marks,
            made: marks.made && drawMade(marks.made, own),
            mark: (words, color) =>
              own.run("mark", () => marks.mark(words, color)),
            comment: (words) => own.run("comment", () => marks.comment(words)),
          },
    actions: actions.map((action) => ({
      ...action,
      run: (words) => own.run("run", () => action.run(words)),
    })),
  }),
  card: (card, own) => ({
    name: card.name,
    target: card.target,
    body:
      "mount" in card.body ? own.node(card.body) : drawMessage(card.body, own),
    closed: () => own.close(() => card.closed()),
  }),
  "sidebar-tab": (tab, own) => ({ ...tab, content: own.node(tab.content) }),
  need: ({ needs, text, action }, own) => ({
    needs,
    text,
    action: {
      name: action.name,
      run: () => own.run("message", () => action.run()),
    },
  }),
  search: (provider, own) => ({
    id: provider.id,
    name: provider.name,
    search: (query, signal) => own.search(provider, query, signal),
  }),
};
