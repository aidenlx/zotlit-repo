import type {
  ContentNode,
  ContributionKind,
  DrawnContent,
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

export function nowOrAfter(
  waits: readonly (Promise<void> | undefined)[],
  next: () => void,
): Promise<void> | undefined {
  const pending = waits.filter((wait) => wait !== undefined);
  if (pending.length > 0) return Promise.all(pending).then(next);
  next();
  return undefined;
}

export class Registration {
  readonly #options: RegistrationOptions;
  readonly #asked = new Set<Fiber.Fiber<unknown, unknown>>();
  #nodes = new Map<ContentNode, DrawnNode>();
  #lastNodes = new Map<ContentNode, DrawnNode>();
  #closed: () => unknown = () => {};
  #generation = 0;
  #live = true;

  constructor(options: RegistrationOptions) {
    this.#options = options;
  }

  get fence(): Fence {
    return this.#options.fence;
  }

  get kind(): ContributionKind {
    return this.#options.kind;
  }

  get live(): boolean {
    return this.#live;
  }

  run(name: string, callback: () => unknown): void {
    if (!this.#live) return;
    const { documentScope } = this.#options;
    const generation = this.#generation;
    const scope = documentScope();
    this.fence.run(
      this.#phase(name),
      callback,
      () =>
        this.#live &&
        this.#generation === generation &&
        documentScope() === scope,
    );
  }

  node(node: ContentNode): DrawnContent {
    const drawn =
      this.#nodes.get(node) ??
      this.#lastNodes.get(node) ??
      new DrawnNode(node, this.fence, this.#options.kind);
    this.#nodes.set(node, drawn);
    return drawn;
  }

  ask<A>(
    name: string,
    question: (stopped: AbortSignal) => Promise<A>,
    signal?: AbortSignal,
  ): Promise<A | null> {
    const scope = this.#options.documentScope();
    if (!this.#live || !scope) return Promise.resolve(null);
    const answer = Effect.withFiber<A | null>((fiber) => {
      this.#asked.add(fiber);
      return reportFailure(Effect.promise(question), (error) =>
        this.fence.fail(this.#phase(name), error),
      ).pipe(
        Effect.map((given) => given ?? null),
        Effect.ensuring(Effect.sync(() => this.#asked.delete(fiber))),
      );
    });
    return settleIn(scope, answer, { interrupted: null, signal });
  }

  renew(offer: () => void): void {
    const last = this.#nodes;
    this.#generation++;
    if (this.kind === "search") this.#dropAnswers();
    this.#lastNodes = last;
    this.#nodes = new Map();
    offer();
    this.#lastNodes = new Map();
    for (const [node, drawn] of last) if (!this.#nodes.has(node)) drawn.end();
  }

  onClosed(closed: () => unknown): void {
    this.#closed = closed;
  }

  finishNodes(): Promise<void> | undefined {
    const drawn = [...this.#nodes.values()];
    return nowOrAfter(
      drawn.map((node) => node.finish()),
      () => {},
    );
  }

  close(): void {
    void nowOrAfter([this.finishNodes()], () => {
      if (!this.#live) return;
      this.end();
      this.fence.run(this.#phase("closed"), this.#closed);
    });
  }

  windowMigrated(): void {
    for (const drawn of this.#nodes.values()) drawn.windowMigrated();
  }

  end(): void {
    if (!this.#live) return;
    this.#live = false;
    this.#dropAnswers();
    this.#options.onEnd();
    for (const drawn of this.#nodes.values()) drawn.end();
  }

  #phase(name: string): string {
    return `${this.#options.kind}:${name}`;
  }

  #dropAnswers(): void {
    for (const fiber of this.#asked) fiber.interruptUnsafe();
  }
}
