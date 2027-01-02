import type {
  Contributed,
  ContributionKind,
} from "#/core/extensions/contribution.ts";
import type { ShellEvent } from "#/core/shell/machine.ts";

export interface ToolInHand {
  readonly extension: string | null;
  readonly id: string;
}

export const isSameTool = (a: ToolInHand | null, b: ToolInHand | null) =>
  a?.extension === b?.extension && a?.id === b?.id;

interface InUse {
  readonly hand: ToolInHand | null;
  readonly hasJustMade: boolean;
}

export function eventsOfRemoval(
  before: Contributed,
  after: Contributed,
  { hand, hasJustMade }: InUse,
): readonly ShellEvent[] {
  const events: ShellEvent[] = [];
  const firstGoes = (kind: ContributionKind) => {
    const [first] = before[kind];
    return (
      first &&
      !after[kind].some((it) => it.contributionId === first.contributionId)
    );
  };
  const hasHand = after.tools.some(({ extension, value }) =>
    value.some(({ id }) => isSameTool({ extension, id }, hand)),
  );
  if (hand && !hasHand) events.push({ type: "tool-goes" });
  if (
    (before.card.length > 0 && after.card.length === 0) ||
    (hasJustMade && firstGoes("selection"))
  )
    events.push({ type: "card-goes" });
  if (firstGoes("message")) events.push({ type: "message-goes" });
  if (before.need.length > 0 && after.need.length === 0)
    events.push({ type: "need-goes" });
  return events;
}
