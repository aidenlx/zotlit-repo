import { describe, expect, it } from "vitest";

import { HOST_OBSIDIAN_ENV, hostObsidianRefusal } from "./host-obsidian.ts";

describe("hostObsidianRefusal", () => {
  it.each([
    ["Claude Code", { CLAUDECODE: "1" }],
    ["Codex", { CODEX_THREAD_ID: "thread" }],
    ["Antigravity", { ANTIGRAVITY_CONVERSATION_ID: "conversation" }],
    ["another agent", { AI_AGENT: "agent" }],
  ])("refuses %s and names the way through a Run Container", (_, env) => {
    const refusal = hostObsidianRefusal("obsidian-vault open", env);
    expect(refusal).toMatch(/^obsidian-vault open: refused/);
    expect(refusal).toContain("ZOTLIT_E2E_HOLD=1");
    expect(refusal).toContain("docker exec");
    expect(refusal).toContain(`${HOST_OBSIDIAN_ENV}=1`);
  });

  it.each([
    ["a person", {}],
    [
      "an agent in the Run Container",
      { CLAUDECODE: "1", ZOTLIT_RUN_CONTAINER: "1" },
    ],
    [
      "an agent that looks at a problem of the host app",
      { CLAUDECODE: "1", [HOST_OBSIDIAN_ENV]: "1" },
    ],
  ])("lets %s through", (_, env) => {
    expect(hostObsidianRefusal("obsidian-vault open", env)).toBeUndefined();
  });
});
