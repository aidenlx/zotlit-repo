import { Effect } from "effect";

import { ZoteroEnv } from "#kit/env.ts";

export const docsUrl = (path: string) =>
  Effect.map(Effect.service(ZoteroEnv), ({ locale }) => {
    const prefix = locale === "zh-CN" ? "/zh-CN" : "";
    return `https://zotlit.com${prefix}${path}`;
  });
