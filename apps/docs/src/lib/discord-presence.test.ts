import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";

import { hasOnlineCount, parseInviteOnline } from "./discord-presence.ts";
import { keepLastGood } from "./keep-last-good.ts";

it("reads the approximate presence count", () => {
  expect(
    parseInviteOnline({
      approximate_presence_count: 5,
      approximate_member_count: 109,
    }),
  ).toBe(5);
});

it.each([null, {}, { approximate_presence_count: "5" }])(
  "gives no count for %j",
  (body) => {
    expect(parseInviteOnline(body)).toBeNull();
  },
);

it("keeps the last online count when a refresh finds none", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const queryKey = ["discord-online"];
  queryClient.setQueryData(queryKey, 5);
  await expect(
    queryClient.query({
      queryKey,
      queryFn: keepLastGood(async () => null, hasOnlineCount),
    }),
  ).rejects.toThrow();
  expect(queryClient.getQueryData(queryKey)).toBe(5);
});
