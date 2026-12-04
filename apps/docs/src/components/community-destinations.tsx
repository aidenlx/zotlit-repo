import { MessageSquare } from "lucide-react";

import { DiscordMark } from "#components/discord-mark.tsx";
import { discordInviteCode } from "#lib/shared.ts";
import { m } from "#paraglide/messages.js";

export const communityDestinations = () => [
  {
    id: "forum" as const,
    label: m.docs_community_forum(),
    title: m.docs_community_ideas_title(),
    description: m.docs_community_ideas_description(),
    cta: m.docs_community_open_forum(),
    href: "https://forum.zotlit.com/",
    Mark: MessageSquare,
  },
  {
    id: "discord" as const,
    label: m.docs_community_discord(),
    title: m.docs_community_chat_title(),
    description: m.docs_community_chat_description(),
    cta: m.docs_community_join(),
    href: `https://discord.gg/${discordInviteCode}`,
    Mark: DiscordMark,
  },
];
