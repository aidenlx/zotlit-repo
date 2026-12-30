import type {
  ContentNode,
  ContributionKind,
  SearchProvider,
  SearchQuery,
  SearchRow,
} from "#/core/extensions/contribution.ts";
import type { Fence } from "#/core/extensions/fence.ts";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";

import { DrawnNode } from "#/core/extensions/content.ts";
import { reportFailure, settleIn } from "#/core/internal/scheduler.ts";

interface RegistrationOptions {
  readonly fence: Fence;
  readonly kind: ContributionKind;
  readonly documentScope: () => Scope.Scope | null;
  readonly onEnd: () => void;
}

/** What one contribution holds: the nodes that are mounted, and the searches that run. */
export class Registration {
  readonly #options: RegistrationOptions;
  readonly #searches = new Set<Fiber.Fiber<unknown, unknown>>();
  #nodes = new Map<ContentNode, DrawnNode>();
  #lastNodes = new Map<ContentNode, DrawnNode>();
  #live = true;

  constructor(options: RegistrationOptions) {
    this.#options = options;
  }

  get fence(): Fence {
    return this.#options.fence;
  }

  get live(): boolean {
    return this.#live;
  }

  run(name: string, callback: () => unknown): void {
    if (this.#live) this.fence.run(this.#phase(name), callback);
  }

  node(node: ContentNode): ContentNode {
    const drawn =
      this.#nodes.get(node) ??
      this.#lastNodes.get(node) ??
      new DrawnNode(node, this.fence, this.#options.kind);
    this.#nodes.set(node, drawn);
    return drawn;
  }

  search(
    provider: SearchProvider,
    query: SearchQuery,
    signal: AbortSignal,
  ): Promise<readonly SearchRow[] | null> {
    const scope = this.#options.documentScope();
    if (!this.#live || !scope) return Promise.resolve(null);
    const answer = Effect.withFiber<readonly SearchRow[] | null>((fiber) => {
      this.#searches.add(fiber);
      return reportFailure(
        Effect.promise((stopped) => provider.search(query, stopped)),
        (error) => this.fence.fail(this.#phase("search"), error),
      ).pipe(
        Effect.map((rows) => rows ?? null),
        Effect.ensuring(Effect.sync(() => this.#searches.delete(fiber))),
      );
    });
    return settleIn(scope, answer, { interrupted: null, signal });
  }

  /** `offer` gives the next value. A node that is not in it goes. */
  renew(offer: () => void): void {
    const last = this.#nodes;
    this.#stopSearches();
    this.#lastNodes = last;
    this.#nodes = new Map();
    offer();
    this.#lastNodes = new Map();
    for (const [node, drawn] of last) if (!this.#nodes.has(node)) drawn.close();
  }

  /** The reader closes the contribution, and tells the extension. */
  close(closed: () => unknown): void {
    if (!this.#live) return;
    this.end();
    this.fence.run(this.#phase("closed"), closed);
  }

  windowMigrated(): void {
    for (const drawn of this.#nodes.values()) drawn.windowMigrated();
  }

  end(): void {
    if (!this.#live) return;
    this.#live = false;
    this.#stopSearches();
    this.#options.onEnd();
    for (const drawn of this.#nodes.values()) drawn.close();
  }

  #phase(name: string): string {
    return `${this.#options.kind}:${name}`;
  }

  #stopSearches(): void {
    for (const fiber of this.#searches) fiber.interruptUnsafe();
  }
}
