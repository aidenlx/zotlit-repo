export {};

declare global {
  interface ImportMetaEnv {
    readonly VITE_CF_BEACON_TOKEN?: string;
    readonly VITE_UMAMI_WEBSITE_ID?: string;
  }

  const __DOCS_CHINESE_PAGES__: string[];
  const __LEARN_MEDIA__: import("./lib/learn-media.ts").LearnMedia;
  const __PREVIEW_BUILD__: boolean;
  const __FIRST_COMMIT_DAYS__: Record<string, string>;
}
