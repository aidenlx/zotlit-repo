import { describe, expect, it } from "vitest";

import { lineOrigins } from "@zotlit/cloud-contract/lines";

import { cloudConfig } from "./cloud.ts";

describe("the cloud configuration of a line", () => {
  it("takes the origins of the line when the build gives no override", () => {
    expect(cloudConfig("beta")).toEqual(lineOrigins("beta"));
    expect(cloudConfig("production", undefined)).toEqual(
      lineOrigins("production"),
    );
  });

  it("derives the api audience and the issuer from the origins of an override", () => {
    expect(
      cloudConfig("beta", {
        accountOrigin: "http://127.0.0.1:4001",
        apiOrigin: "http://127.0.0.1:4002",
      }),
    ).toEqual({
      accountOrigin: "http://127.0.0.1:4001",
      apiOrigin: "http://127.0.0.1:4002",
      apiAudience: "http://127.0.0.1:4002/",
      issuer: "http://127.0.0.1:4001/api/auth",
    });
  });

  it.each([null, "http://127.0.0.1:4001", { accountOrigin: 1 }])(
    "keeps the origins of the line for the override %j, which names no two origins",
    (override) => {
      expect(cloudConfig("beta", override)).toEqual(lineOrigins("beta"));
    },
  );
});
