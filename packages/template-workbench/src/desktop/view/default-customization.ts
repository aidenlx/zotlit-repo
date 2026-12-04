import { Effect } from "effect";

import type { Customization } from "./model.ts";

export interface DefaultDraftEditPolicy {
  readonly readOnly: boolean;
  requestSave(external: boolean): boolean;
}

export function defaultDraftEditPolicy(draft: boolean): DefaultDraftEditPolicy {
  return {
    readOnly: draft,
    requestSave: (external) => !draft && !external,
  };
}

export function defaultBindingPlan(
  controllerSource: string,
  openedSource: string,
): { readonly source: string; readonly retainController: boolean } {
  return {
    source: openedSource,
    retainController: controllerSource === openedSource,
  };
}

export function bindDefaultController<
  Controller extends {
    readonly source: string;
    setReadOnly(readOnly: boolean): void;
  },
>(
  controller: Controller,
  openedSource: string,
  replace: (source: string) => Controller,
): Controller {
  const plan = defaultBindingPlan(controller.source, openedSource);
  controller.setReadOnly(false);
  return plan.retainController ? controller : replace(plan.source);
}

export function defaultCustomizationPresentation(status: Customization): {
  readonly action: "customize" | "creating" | "retry";
  readonly disabled: boolean;
  readonly alert: boolean;
} {
  switch (status) {
    case "pending":
      return { action: "creating", disabled: true, alert: false };
    case "failed":
      return { action: "retry", disabled: false, alert: true };
    case "idle":
      return { action: "customize", disabled: false, alert: false };
  }
}

export interface DefaultCustomizationHost<
  Controller,
  File,
  MaterializeError,
  MaterializeContext,
  BindError,
  BindContext,
  FinishError,
  FinishContext,
> {
  current(): { readonly draft: boolean; readonly controller: Controller };
  status(): Customization;
  setStatus(status: Customization): void;
  materialize: Effect.Effect<
    { readonly file: File },
    MaterializeError,
    MaterializeContext
  >;
  bind(
    file: File,
    controller: Controller,
  ): Effect.Effect<void, BindError, BindContext>;
  finish: Effect.Effect<void, FinishError, FinishContext>;
}

export function customizeDefault<
  Controller,
  File,
  MaterializeError,
  MaterializeContext,
  BindError,
  BindContext,
  FinishError,
  FinishContext,
>(
  host: DefaultCustomizationHost<
    Controller,
    File,
    MaterializeError,
    MaterializeContext,
    BindError,
    BindContext,
    FinishError,
    FinishContext
  >,
): Effect.Effect<
  void,
  MaterializeError | BindError | FinishError,
  MaterializeContext | BindContext | FinishContext
> {
  const opened = host.current();
  if (!opened.draft) return Effect.void;
  host.setStatus("pending");
  return Effect.gen(function* () {
    const { file } = yield* host.materialize;
    const current = host.current();
    if (!current.draft || current.controller !== opened.controller) return;
    yield* host.bind(file, opened.controller);
    yield* host.finish;
  }).pipe(
    Effect.tapError(() => Effect.sync(() => host.setStatus("failed"))),
    Effect.ensuring(
      Effect.sync(() => {
        if (host.status() === "pending") host.setStatus("idle");
      }),
    ),
  );
}
