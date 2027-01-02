import { OpenApi } from "effect/http-api";
import { describe, expect, it } from "vitest";

import { CompanionApi } from "./companion-api.ts";

describe("the OpenAPI document of CompanionApi", () => {
  it("matches the recorded contract", async () => {
    await expect(
      `${JSON.stringify(OpenApi.fromApi(CompanionApi), null, 2)}\n`,
    ).toMatchFileSnapshot("./companion-api.openapi.json");
  });
});
