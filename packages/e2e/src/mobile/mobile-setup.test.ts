import { expect, it, vi } from "vitest";

import { afterFailedSetup } from "./mobile-setup.ts";

it("stops the server and the emulator when the evidence write fails", async () => {
  const stopped: string[] = [];
  using _error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await afterFailedSetup(
    () => Promise.reject(new Error("disk full")),
    async () => {
      stopped.push("server", "emulator");
    },
  );
  expect(stopped).toEqual(["server", "emulator"]);
  expect(_error).toHaveBeenCalledWith(
    "The evidence of the failed set-up was not saved: Error: disk full",
  );
});
