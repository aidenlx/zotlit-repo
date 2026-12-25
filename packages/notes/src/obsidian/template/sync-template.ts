import { Cause, Effect, Exit, Result } from "effect";

import type { CompiledFrontmatterField } from "@zotlit/templates/frontmatter";

import type { TemplateFailure, TemplateOperations } from "./service.ts";
import { Template } from "./service.ts";

import { plainTemplateError } from "#core/template/errors.ts";

export const syncTemplate: Effect.Effect<
  Pick<
    TemplateOperations,
    | "render"
    | "renderManagedContent"
    | "renderCitation"
    | "renderProfileAnnotation"
    | "frontmatterFields"
  >,
  never,
  Template
> = Effect.gen(function* () {
  const template = yield* Template;
  yield* Effect.ignore(template.wait);
  const context = yield* Effect.context<never>();
  const runSync = Effect.runSyncWith(context);
  const read = <A>(effect: Effect.Effect<A, TemplateFailure>): A => {
    const exit = runSync(Effect.exit(effect));
    if (Exit.isSuccess(exit)) return exit.value;
    const failure = Cause.findError(exit.cause);
    throw Result.isSuccess(failure)
      ? plainTemplateError(failure.success)
      : Cause.squash(exit.cause);
  };
  return {
    render: (name, data) => read(template.render(name, data)),
    renderManagedContent: (data) => read(template.renderManagedContent(data)),
    renderCitation: (refs, variant) =>
      read(template.renderCitation(refs, variant)),
    renderProfileAnnotation: (data, options) =>
      read(template.renderProfileAnnotation(data, options)),
    get frontmatterFields(): readonly CompiledFrontmatterField[] {
      return read(template.frontmatterFields);
    },
  };
});
