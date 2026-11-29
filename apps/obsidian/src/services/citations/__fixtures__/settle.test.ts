import { describe, expect, it } from "vitest";

import { settleOn } from "./settle.ts";

describe("settleOn", () => {
  it("checks again after a change and ends once the check holds", async () => {
    let value = 0;
    const waiters: (() => void)[] = [];
    const checks: number[] = [];

    const settled = settleOn(
      () => new Promise<void>((resolve) => waiters.push(resolve)),
      () => {
        checks.push(value);
        expect(value).toBe(2);
      },
      60_000,
    );
    value = 2;
    for (const resolve of waiters.splice(0)) resolve();

    await settled;
    expect(checks).toEqual([0, 2]);
  });

  it("throws the last assertion error once its time is spent", async () => {
    await expect(
      settleOn(
        () => new Promise(() => {}),
        () => expect("pending").toBe("settled"),
        0,
      ),
    ).rejects.toThrow("expected 'pending' to be 'settled'");
  });
});
