import assert from "node:assert/strict";
import { it } from "vitest";

import {
  ANDROID_JOURNEYS,
  CONTAINER_JOURNEYS,
  FOCUSED_JOURNEY_COMMAND,
  FOCUSED_TEST_COMMAND,
  FULL_RUN_ENV,
  fullRunVerdict,
  unfocusedJourneyRun,
  unfocusedVitestRun,
} from "./focused-run.ts";

const wholePackage = unfocusedVitestRun({})!;
const agent = { CLAUDECODE: "1" };
const refusal = (env: NodeJS.ProcessEnv) => {
  const verdict = fullRunVerdict(wholePackage, env);
  return verdict.kind === "refused" ? verdict.message : undefined;
};

for (const env of [
  agent,
  { CODEX_THREAD_ID: "thread" },
  { ANTIGRAVITY_CONVERSATION_ID: "conversation" },
  { AI_AGENT: "agent" },
  { ...agent, [FULL_RUN_ENV]: "1" },
])
  it(`refuses the full run of ${JSON.stringify(env)} and names the focused command and the way out`, () => {
    const message = refusal(env) ?? "";
    assert.ok(message.includes(FOCUSED_TEST_COMMAND));
    assert.ok(message.includes(`${FULL_RUN_ENV}=release`));
    assert.ok(message.includes(`${FULL_RUN_ENV}=maintainer`));
  });

for (const env of [
  {},
  { ...agent, GITHUB_ACTIONS: "true" },
  { ...agent, ZOTLIT_RUN_CONTAINER: "1" },
])
  it(`lets the full run of ${JSON.stringify(env)} start without a note`, () => {
    assert.deepEqual(fullRunVerdict(wholePackage, env), { kind: "pass" });
  });

for (const reason of ["release", "maintainer"])
  it(`lets an agent start a full run for ${reason} and notes it`, () => {
    const verdict = fullRunVerdict(wholePackage, {
      ...agent,
      [FULL_RUN_ENV]: reason,
    });
    assert.equal(verdict.kind, "pass");
    assert.ok(
      "note" in verdict && verdict.note?.includes(`${FULL_RUN_ENV}=${reason}`),
    );
  });

it("takes a Vitest run as focused when it names a file or the changed sources", () => {
  for (const selection of [
    { filenamePattern: ["src/find.test.ts"] },
    { filenamePattern: ["./src/a.dom.test.tsx:12", "/repo/src/b.bench.ts"] },
    { config: { related: ["/repo/src/find.ts"] } },
    { filenamePattern: ["src/find.test.ts", "src/core/read.test.ts"] },
    { config: { changed: "HEAD~1" } },
  ])
    assert.equal(unfocusedVitestRun(selection), undefined);
  for (const selection of [
    { filenamePattern: undefined, config: { related: undefined } },
    { filenamePattern: ["src/"] },
    { filenamePattern: ["src/core/find"] },
    { filenamePattern: [".test.ts"] },
    { filenamePattern: ["test.ts"] },
    { filenamePattern: ["src/find.test.ts", "src/core"] },
    { filenamePattern: [], config: { related: [], changed: false } },
  ])
    assert.ok(unfocusedVitestRun(selection));
});

it("takes a journey run as focused when it names one file and a case, or is held", () => {
  const file = { files: ["src/reader.e2e.ts"] };
  for (const run of [
    { ...file, testName: "R-2" },
    { ...file, held: true },
  ])
    assert.equal(unfocusedJourneyRun(CONTAINER_JOURNEYS, run), undefined);
  for (const run of [
    file,
    { files: [], testName: "R-2" },
    { files: ["src/"], testName: "R-2" },
    { files: [...file.files, "src/query-cli.e2e.ts"], testName: "R-2" },
    { ...file, testName: "R-2", repeat: 20 },
    { ...file, held: true, repeat: 2 },
  ])
    assert.ok(
      unfocusedJourneyRun(CONTAINER_JOURNEYS, run)?.instead.includes(
        FOCUSED_JOURNEY_COMMAND,
      ),
    );
});

it("takes an Android run as focused when it names a journey file and a case, and names its own command", () => {
  const files = ["src/mobile/query-block.mobile.ts"];
  assert.equal(
    unfocusedJourneyRun(ANDROID_JOURNEYS, { files, testName: /CSV/ }),
    undefined,
  );
  assert.ok(
    unfocusedJourneyRun(ANDROID_JOURNEYS, { files })?.instead.startsWith(
      "pnpm e2e:mobile src/mobile/",
    ),
  );
});
