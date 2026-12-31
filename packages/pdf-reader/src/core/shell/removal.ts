import type {
  Contributed,
  ContributionKind,
} from "#/core/extensions/contribution.ts";
import type { ShellEvent } from "#/core/shell/machine.ts";

export interface ToolInHand {
  readonly extension: string | null;
  readonly id: string;
}

export function eventsOfRemoval(
  before: Contributed,
  after: Contributed,
  hand: ToolInHand | null,
): readonly ShellEvent[] {
  const events: ShellEvent[] = [];
  const firstGoes = (kind: ContributionKind) => {
    const [first] = before[kind];
    return (
      first &&
      !after[kind].some((it) => it.contributionId === first.contributionId)
    );
  };
  const hasHand = after.tools.some(
    ({ extension, value }) =>
      extension === hand?.extension && value.some(({ id }) => id === hand.id),
  );
  if (hand && !hasHand) events.push({ type: "close-tool" });
  if (before.card.length > 0 && after.card.length === 0)
    events.push({ type: "end-writing" }, { type: "mark-goes" });
  if (firstGoes("message"))
    events.push({ type: "message-ends" }, { type: "close-message" });
  if (before.need.length > 0 && after.need.length === 0)
    events.push({ type: "need-goes" });
  return events;
}
