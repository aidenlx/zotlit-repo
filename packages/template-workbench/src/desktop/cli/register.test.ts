import { it } from "@effect/vitest";
import { Context, Effect } from "effect";
import { describe, expect, vi } from "vitest";

import { fakeCliHost } from "@zotlit/obsidian-kit/__fixtures__/cli-host.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { registerTemplateWorkbench } from "./register.ts";

import { workbenchContext } from "#__fixtures__/cli.ts";
import { parseJsonObject } from "#__fixtures__/json-object.ts";

const env = Context.make(
  ObsidianEnv,
  stubService<ObsidianEnv["Service"]>("ObsidianEnv", { apiVersion: "1.0.0" }),
);

describe("Template Workbench CLI registration", () => {
  it.effect.each(["template-source", "frontmatter-set"])(
    "retires %s before reading or writing legacy settings",
    (name) =>
      Effect.gen(function* () {
        const { host, command } = fakeCliHost();
        const update = vi.fn();
        registerTemplateWorkbench(
          { ...host, manifest: { version: "test" } },
          workbenchContext(
            env,
            Context.make(
              PluginSettings,
              stubService<PluginSettings["Service"]>("PluginSettings", {
                update,
              }),
            ),
          ),
        );
        const retired = command(`zotlit:${name}`);
        expect(
          Object.values(retired.flags ?? {}).every((flag) => !flag.required),
        ).toBe(true);
        const output = yield* retired.handler(
          cliInput({
            field: "title",
            expr: "zt.title",
          }),
        );
        const result = parseJsonObject<{ diagnostic: { hint: string } }>(
          output,
        );
        expect(result).toMatchObject({
          ok: false,
          contractVersion: 9,
          diagnostic: { code: "COMMAND_RETIRED" },
        });
        expect(result.diagnostic.hint).toContain(
          "legacy template conversion in settings",
        );
        expect(result.diagnostic.hint).toContain("template-check");
        expect(update).not.toHaveBeenCalled();
      }),
  );
});
