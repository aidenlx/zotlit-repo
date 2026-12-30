import type { Contributed } from "#/core/extensions/contribution.ts";
import type { ShellEvent } from "#/core/shell/machine.ts";

const pressedTools = ({ tools }: Contributed) =>
  tools.flatMap(({ extension, value }) =>
    value.filter((tool) => tool.pressed).map(({ id }) => ({ extension, id })),
  );

/** What closes in the shell when a contribution that is open goes away. */
export function eventsOfRemoval(
  before: Contributed,
  after: Contributed,
): readonly ShellEvent[] {
  const events: ShellEvent[] = [];
  const hasTool = (gone: { extension: string | null; id: string }) =>
    after.tools.some(
      ({ extension, value }) =>
        extension === gone.extension && value.some(({ id }) => id === gone.id),
    );
  if (pressedTools(before).some((tool) => !hasTool(tool)))
    events.push({ type: "close-tool" });
  const card = before.card.at(-1);
  if (card && after.card.length === 0) {
    if ("mount" in card.value.body)
      // The writing ends first: `mark-goes` waits for the end of it.
      events.push({ type: "end-writing" }, { type: "mark-goes" });
    // A message with Undo has no end of its own.
    else events.push({ type: "message-ends" }, { type: "close-message" });
  }
  if (before.need.length > 0 && after.need.length === 0)
    events.push({ type: "need-goes" });
  return events;
}
