import { expect, it } from "vitest";

import { lookupAnswer } from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

import {
  lookupObservation,
  lookupObservationsDelivered,
} from "./citation-lookup.ts";

it("settles once every open observation has delivered its answer", async () => {
  const answer = Promise.withResolvers<ReturnType<typeof lookupAnswer>>();
  let changes = 0;
  using observation = lookupObservation(
    () => answer.promise,
    () => {
      changes += 1;
    },
  );
  observation.set({ citekeys: ["doe2024"] });
  const before = changes;
  const delivered = lookupObservationsDelivered();

  answer.resolve(lookupAnswer());
  await delivered;

  expect(observation.current?.status).toBe("fresh");
  expect(changes).toBe(before + 1);
});
