import type { NoCopyDiagnostic, ReplicaStatus } from "#interface.ts";
import { expect } from "vitest";

import { expectDescription } from "@zotlit/query-views/__fixtures__/item-query/operational-diagnostic.ts";

export function expectNoCopy(
  text: string,
  status: ReplicaStatus,
  command?: string,
) {
  const answer = JSON.parse(text) as {
    diagnostic: NoCopyDiagnostic;
  };
  expect(answer).toMatchObject({
    ...(command && { command }),
    ok: false,
    diagnostic: { code: "source-unavailable" },
  });
  const { diagnostic } = answer;
  expectDescription(diagnostic);
  expect(diagnostic.message).toContain("no copy of the library");
  if ("reason" in status) {
    expect(diagnostic.message).not.toContain(status.reason);
    expect(diagnostic.replica).not.toMatchObject({ reason: status.reason });
    if ("reason" in diagnostic.replica)
      expect(diagnostic.message).toContain(diagnostic.replica.reason);
    expect(diagnostic.replica).toMatchObject({
      state: status.state,
      copy: null,
      reason: expect.any(String) as unknown,
    });
  } else expect(diagnostic.replica).toEqual(status);
}
