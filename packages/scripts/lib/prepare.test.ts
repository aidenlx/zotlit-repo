import { expect, it } from "vitest";

import { PATCH_COMMAND, prepare } from "./prepare.ts";

it.each([1, null])(
  "stops the install when the Effect patch exits with %s",
  (status) => {
    const commands: string[] = [];
    const reports: string[] = [];
    const exit = prepare(
      (command) => {
        commands.push(command);
        return command === PATCH_COMMAND ? status : 0;
      },
      (message) => reports.push(message),
    );

    expect({ exit, commands, reports }).toEqual({
      exit: 1,
      commands: [PATCH_COMMAND],
      reports: [expect.stringContaining(`failed (exit ${status})`)],
    });
  },
);

it("installs the Git hooks after the patch, and a hook failure leaves the install alone", () => {
  const commands: string[] = [];
  const exit = prepare(
    (command) => {
      commands.push(command);
      return command === PATCH_COMMAND ? 0 : 1;
    },
    () => undefined,
  );

  expect({ exit, commands }).toEqual({
    exit: 0,
    commands: [PATCH_COMMAND, "lefthook install"],
  });
});
