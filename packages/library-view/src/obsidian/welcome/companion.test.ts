// @vitest-environment happy-dom
import { expect, it } from "vitest";

import { companionInstalledAtom } from "./companion.ts";

import { makeWelcomeHost, untilAtom } from "#__fixtures__/welcome.ts";

it("reads ZotLit Companion as installed from the Zotero add-on list", async () => {
  await using host = await makeWelcomeHost({ companionInstalled: () => true });
  using _held = {
    [Symbol.dispose]: host.registry.mount(companionInstalledAtom),
  };
  await untilAtom(
    host.registry,
    companionInstalledAtom,
    (installed) => installed,
  );
});

it("reads the add-on list again when the researcher returns from Zotero", async () => {
  let installed = false;
  let reads = 0;
  const firstRead = Promise.withResolvers<void>();
  await using host = await makeWelcomeHost({
    companionInstalled: () => {
      reads += 1;
      firstRead.resolve();
      return installed;
    },
  });
  using _held = {
    [Symbol.dispose]: host.registry.mount(companionInstalledAtom),
  };
  await firstRead.promise;
  expect(reads).toBe(1);
  expect(host.registry.get(companionInstalledAtom)).toBe(false);

  installed = true;
  window.dispatchEvent(new Event("focus"));
  await untilAtom(
    host.registry,
    companionInstalledAtom,
    (installed) => installed,
  );
});
