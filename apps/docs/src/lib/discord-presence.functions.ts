import { queryOptions } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";

import {
  discordInviteUrl,
  hasOnlineCount,
  parseInviteOnline,
  presenceFreshness,
} from "./discord-presence.ts";
import { keepLastGood } from "./keep-last-good.ts";
import { cached } from "./swr-cache.ts";

const getDiscordOnline = createServerFn({ method: "GET" }).handler(() => {
  setResponseHeader(
    "cache-control",
    "public, max-age=60, stale-while-revalidate=600",
  );
  return cached("discord-presence", presenceFreshness, async (fetch) => {
    const response = await fetch(discordInviteUrl);
    return response.ok ? parseInviteOnline(await response.json()) : null;
  });
});

export const discordOnlineQuery = queryOptions({
  queryKey: ["discord-online"],
  queryFn: keepLastGood(() => getDiscordOnline(), hasOnlineCount),
  staleTime: 60_000,
  gcTime: 60 * 60_000,
  retry: 1,
});
