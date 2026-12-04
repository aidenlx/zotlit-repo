import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";

import { keepLastGood } from "./keep-last-good.ts";

const queryKey = ["fact"];
const hasData = (value: string | null) => value !== null;

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

it("rejects an empty refresh and keeps the last good value", async () => {
  const queryClient = client();
  queryClient.setQueryData(queryKey, "baked");
  await expect(
    queryClient.query({
      queryKey,
      queryFn: keepLastGood(async () => null, hasData),
    }),
  ).rejects.toThrow();
  expect(queryClient.getQueryData(queryKey)).toBe("baked");
});

it("replaces the last good value with a refresh that has data", async () => {
  const queryClient = client();
  queryClient.setQueryData(queryKey, "baked");
  await queryClient.query({
    queryKey,
    queryFn: keepLastGood(async () => "fresh", hasData),
  });
  expect(queryClient.getQueryData(queryKey)).toBe("fresh");
});

it("answers an empty first read, so the page still renders", async () => {
  await expect(
    client().query({
      queryKey,
      queryFn: keepLastGood(async () => null, hasData),
    }),
  ).resolves.toBe(null);
});
