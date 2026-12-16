import { describe, expect, it } from "vitest";

import { indexMessages, stepLine } from "./emit.ts";
import { stepLabel } from "./recording.ts";
import { parseRequest } from "./request.ts";
import { insert } from "./walk.ts";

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

  /** A CDP session whose focused field hides its text when `hides` is true; it records each inserted text. */
  const focusedField = (hides: boolean) => {
    const typed: unknown[] = [];
    const session = {
      send: (
        method: string,
        params?: { expression?: string; text?: string },
      ) => {
        if (method === "Input.insertText") typed.push(params?.text);
        const asked = params?.expression?.includes('"password"') === true;
        return Promise.resolve({ result: { value: asked && hides } });
      },
    } as Parameters<typeof insert>[0];
    return { session, typed };
  };

  it("refuses a plain text in a field that hides its text, and types a secret there", async () => {
    const { session, typed } = focusedField(true);
    await expect(insert(session, VALUE)).rejects.toThrow(
      /--secret WALK_SECRET_/,
    );
    await insert(session, { secret: "WALK_SECRET_ZOTERO_KEY", value: VALUE });
    expect(typed).toEqual([VALUE]);
  });

  it("types a plain text in a field that shows its text", async () => {
    const { session, typed } = focusedField(false);
    await insert(session, "a title");
    expect(typed).toEqual(["a title"]);
  });

  it("refuses to type when no editable field has focus", async () => {
    const typed: unknown[] = [];
    const session = {
      send: (method: string, params?: { text?: string }) => {
        if (method === "Input.insertText") typed.push(params?.text);
        if (method === "Runtime.evaluate")
          return Promise.resolve({
            result: {
              value:
                "No focused field: no editable control has focus. Click a field with fill or click first.",
            },
          });
        return Promise.resolve({ result: { value: null } });
      },
    } as Parameters<typeof insert>[0];
    await expect(insert(session, "hello")).rejects.toThrow(
      "No focused field: no editable control has focus. Click a field with fill or click first.",
    );
    expect(typed).toEqual([]);
  });

  it("takes only a name that pnpm e2e passes to a journey", () => {
    expect(() =>
      parseRequest(["type", "--secret", "ZOTERO_KEY"], { ZOTERO_KEY: VALUE }),
    ).toThrow(/Name the secret WALK_SECRET_/);
  });
});
