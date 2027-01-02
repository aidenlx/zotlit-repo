import { OpenApi } from "effect/http-api";
import { describe, expect, it } from "vitest";

import { ObsidianApi } from "./obsidian-api.ts";

describe("the OpenAPI document of ObsidianApi", () => {
  it("matches the recorded contract", async () => {
    await expect(
      `${JSON.stringify(OpenApi.fromApi(ObsidianApi), null, 2)}\n`,
    ).toMatchFileSnapshot("./obsidian-api.openapi.json");
  });
});
