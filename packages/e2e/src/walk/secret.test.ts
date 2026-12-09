import { describe, expect, it } from "vitest";

import { indexMessages, stepLine } from "./emit.ts";
import { stepLabel } from "./recording.ts";
import { parseRequest } from "./request.ts";

const VALUE = "zk-1234-secret";
const env = { WALK_SECRET_ZOTERO_KEY: VALUE };

describe("a secret typed in a walk", () => {
  it("reaches the request as a value, and the step line, the caption and the step record name only the variable", () => {
    const request = parseRequest(
      [
        "fill",
        '{"role":"textbox","name":"API key"}',
        "--secret",
        "WALK_SECRET_ZOTERO_KEY",
      ],
      env,
    );
    expect(request).toEqual({
      verb: "fill",
      loc: { role: "textbox", name: "API key" },
      text: { secret: "WALK_SECRET_ZOTERO_KEY" },
      value: VALUE,
    });
    const { value: _value, ...step } = request as typeof request & {
      value?: string;
    };
    expect(JSON.stringify(step)).not.toContain(VALUE);
    const line = stepLine(
      step as Parameters<typeof stepLine>[0],
      indexMessages({}),
    );
    expect(line).toBe(
      'await walk.fill(run.vaultId, { role: "textbox", name: "API key" }, walk.secret("WALK_SECRET_ZOTERO_KEY"));',
    );
    expect(
      stepLabel({ n: 3, step: step as Parameters<typeof stepLine>[0] }),
    ).toBe('3. fill textbox "API key" with the secret WALK_SECRET_ZOTERO_KEY');
  });

  it("types the value of the variable and refuses a variable that is not set", () => {
    expect(
      parseRequest(["type", "--secret", "WALK_SECRET_ZOTERO_KEY"], env),
    ).toEqual({
      verb: "type",
      text: { secret: "WALK_SECRET_ZOTERO_KEY" },
      value: VALUE,
    });
    expect(() =>
      parseRequest(["type", "--secret", "WALK_SECRET_NOT_SET"], env),
    ).toThrow("Set WALK_SECRET_NOT_SET in the environment of mise run walk");
  });

  it("takes only a name that pnpm e2e passes to a journey", () => {
    expect(() =>
      parseRequest(["type", "--secret", "ZOTERO_KEY"], { ZOTERO_KEY: VALUE }),
    ).toThrow(/Name the secret WALK_SECRET_/);
  });
});
