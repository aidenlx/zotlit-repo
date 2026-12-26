import { Data, Result } from "effect";

import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";

export interface DatabaseProblem {
  readonly pack?: PackBinaryRefusal | undefined;
}

export type LinkOutcomeVariants = {
  InvalidLink: object;
  ForeignSource: object;
  NeedsLocalZotero: object;
  DatabaseUnavailable: DatabaseProblem;
  ItemNotFound: object;
  Opened: object;
};

export type LinkOutcome = Data.TaggedEnum<LinkOutcomeVariants>;

export const LinkOutcome = Data.taggedEnum<LinkOutcome>();

export const refuse = (
  outcome: LinkOutcome,
): Result.Result<never, LinkOutcome> => Result.fail(outcome);
