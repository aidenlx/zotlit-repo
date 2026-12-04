import { Option, Schema } from "effect";

import { discordInviteCode } from "./shared.ts";
import type { Freshness } from "./swr-cache.ts";

export const discordInviteUrl = `https://discord.com/api/v10/invites/${discordInviteCode}?with_counts=true`;

export const presenceFreshness: Freshness = {
  freshMs: 5 * 60_000,
  staleMs: 24 * 60 * 60_000,
  timeoutMs: 3_000,
};

const inviteSchema = Schema.Struct({
  approximate_presence_count: Schema.Finite,
});

export function parseInviteOnline(body: unknown): number | null {
  return Option.match(Schema.decodeUnknownOption(inviteSchema)(body), {
    onNone: () => null,
    onSome: (invite) => invite.approximate_presence_count,
  });
}

export const hasOnlineCount = (count: number | null) => count !== null;
