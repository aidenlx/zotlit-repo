import type {
  ContributeOptions,
  Contributed,
  Contribution,
  ContributionKind,
  Drawn,
  DrawnContributions,
  MadeMark,
  MessageAction,
  Offer,
  ReaderAction,
  ReaderContributions,
  ToolsContribution,
} from "#/core/extensions/contribution.ts";
import type { Fence } from "#/core/extensions/fence.ts";
import type { ReaderAtoms } from "#/core/state/atoms.ts";
import type { PdfReader, PutDownRequest, SurfaceKind } from "#/core/types.ts";
import * as Order from "effect/Order";
import type * as Scope from "effect/Scope";

import { Registration, nowOrAfter } from "#/core/extensions/registration.ts";

interface ContributionsOptions {
  readonly kind: SurfaceKind;
  readonly atoms: ReaderAtoms;
  readonly documentScope: () => Scope.Scope | null;
  readonly onPutDownAsked: (request: PutDownRequest) => void;
}

type Handle<T> = Contribution<T> & Pick<ToolsContribution, "putDown">;

export const DEFAULT_KINDS: readonly SurfaceKind[] = ["view"];

const INERT: Handle<unknown> = {
  replace: () => {},
  putDown: () => {},
  [Symbol.dispose]: () => {},
};

const byPlace: Order.Order<
  Pick<Offer<ContributionKind>, "order" | "extension">
> = Order.combine(
  Order.mapInput(Order.Number, ({ order }) => order),
  Order.mapInput(Order.String, ({ extension }) => extension ?? ""),
);

function withOffer<K extends ContributionKind>(
  kind: K,
  offers: readonly Offer<K>[],
  offer: Offer<K>,
): readonly Offer<K>[] {
  if (kind === "card") return [offer];
  const all = [...offers, offer];
  return kind === "message" ? all : all.toSorted(byPlace);
}

function idsOf(
  value: (ReaderContributions | DrawnContributions)[ContributionKind],
): readonly string[] {
  if ("actions" in value) return value.actions.map(({ id }) => id);
  if ("length" in value) return value.map(({ id }) => id);
  return "id" in value ? [value.id] : [];
}

export class Contributions implements Disposable {
  readonly #options: ContributionsOptions;
  readonly #registrations = new Set<Registration>();
  #lastId = 0;

  constructor(options: ContributionsOptions) {
    this.#options = options;
  }

  by(fence: Fence): PdfReader["contribute"] {
    return <K extends ContributionKind>(
      kind: K,
      value: ReaderContributions[K],
      { kinds = DEFAULT_KINDS, order = 0 }: ContributeOptions = {},
    ) =>
      fence.live && kinds.includes(this.#options.kind)
        ? this.#register(fence, kind, { value, order })
        : INERT;
  }

  release(fence: Fence): void {
    for (const own of [...this.#registrations].reverse())
      if (own.fence === fence) own.end({ save: true });
  }

  windowMigrated(): void {
    for (const own of this.#registrations) own.windowMigrated();
  }

  [Symbol.dispose](): void {
    for (const own of [...this.#registrations].reverse())
      own.end({ save: true });
  }

  #register<K extends ContributionKind>(
    fence: Fence,
    kind: K,
    {
      value,
      order,
    }: { readonly value: ReaderContributions[K]; readonly order: number },
  ): Handle<ReaderContributions[K]> {
    const { extension } = fence;
    const contributionId = ++this.#lastId;
    const refuseTakenId = (next: ReaderContributions[K]) => {
      const others = this.#contributed[kind].filter(
        (it) =>
          it.extension === extension && it.contributionId !== contributionId,
      );
      const ids = [...others.map((it) => it.value), next].flatMap(idsOf);
      const taken = ids.find((id, at) => ids.indexOf(id) !== at);
      if (taken !== undefined)
        throw new Error(
          `${extension ?? "The reader"} has a contribution "${kind}" with the id "${taken}" already`,
        );
    };
    refuseTakenId(value);
    const own = new Registration({
      fence,
      kind,
      documentScope: this.#options.documentScope,
      onEnd: () => {
        this.#registrations.delete(own);
        this.#update(kind, (offers) =>
          offers.filter((it) => it.contributionId !== contributionId),
        );
      },
    });
    const offerOf = (next: ReaderContributions[K]): Offer<K> => ({
      contributionId,
      extension,
      order,
      value: DRAW[kind](next, own),
    });
    let offer = offerOf(value);
    const earlierCards = [...this.#registrations].filter(
      (it) => kind === "card" && it.kind === kind,
    );
    this.#registrations.add(own);
    void nowOrAfter(
      earlierCards.map((card) => card.finishNodes()),
      () => {
        if (own.live)
          this.#update(kind, (offers) => withOffer(kind, offers, offer));
        for (const card of earlierCards) card.close();
      },
    );
    return {
      replace: (next) => {
        if (!own.live) return;
        refuseTakenId(next);
        own.renew(() => {
          offer = offerOf(next);
          this.#update(kind, (offers) =>
            offers.map((it) =>
              it.contributionId === contributionId ? offer : it,
            ),
          );
        });
      },
      putDown: () => {
        if (own.live)
          this.#options.onPutDownAsked({
            extension,
            toolIds: idsOf(offer.value),
          });
      },
      [Symbol.dispose]: () => own.end({ save: false }),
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

const drawAction = (
  action: MessageAction,
  own: Registration,
): Drawn<MessageAction> => ({
  name: action.name,
  run: () => own.run("action", () => action.run()),
});

const drawMade = (made: MadeMark, own: Registration): Drawn<MadeMark> => ({
  recolor: (color) => own.run("recolor", () => made.recolor(color)),
  comment: () => own.run("comment", () => made.comment()),
});

const DRAW: { readonly [K in ContributionKind]: Draw<K> } = {
  tools: (tools, own) =>
    tools.map((tool) => ({
      ...tool,
      options: tool.options && own.node(tool.options),
      held: (on) => own.run("held", () => tool.held(on)),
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
        ? { ...marks, action: marks.action && drawAction(marks.action, own) }
        : {
            ...marks,
            mark: async (words, color) => {
              const made = await own.ask("mark", () =>
                marks.mark(words, color),
              );
              return made && drawMade(made, own);
            },
            comment: (words) => own.run("comment", () => marks.comment(words)),
          },
    actions: actions.map((action) => ({
      ...action,
      run: (words) => own.run("run", () => action.run(words)),
    })),
  }),
  card: (card, own) => {
    own.onClosed(() => card.closed());
    return {
      ...card,
      body: own.node(card.body),
      closed: () => own.close(),
    };
  },
  message: (message, own) => {
    own.onClosed(() => message.closed());
    return {
      ...message,
      action: message.action && drawAction(message.action, own),
      closed: () => own.close(),
    };
  },
  "sidebar-tab": (tab, own) => ({ ...tab, content: own.node(tab.content) }),
  need: (need, own) => ({ ...need, action: drawAction(need.action, own) }),
  search: (provider, own) => ({
    ...provider,
    search: (query, signal) =>
      own.ask("search", (stopped) => provider.search(query, stopped), signal),
  }),
};
