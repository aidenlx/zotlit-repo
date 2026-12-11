import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { scheduleBrowserTask } from "#browser-scheduler.ts";

type InitialValues = NonNullable<
  Parameters<typeof AtomRegistry.make>[0]
>["initialValues"];

export function makeAtomRegistry({
  initialValues,
  idleTTL,
}: {
  readonly initialValues?: InitialValues;
  readonly idleTTL?: number;
} = {}): AtomRegistry.AtomRegistry {
  return AtomRegistry.make({
    initialValues,
    scheduleTask: scheduleBrowserTask,
    defaultIdleTTL: idleTTL,
    timeoutResolution:
      idleTTL === undefined ? undefined : Math.max(1, Math.round(idleTTL / 2)),
  });
}
