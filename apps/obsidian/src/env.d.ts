declare module "*.css" {}

declare module "@zotlit/templates/defaults/*?raw" {
  const source: string;
  export default source;
}

declare module "*.svg?raw" {
  const source: string;
  export default source;
}

declare module "*.yaml?raw" {
  const source: string;
  export default source;
}

declare module "*.lua?raw" {
  const source: string;
  export default source;
}

declare module "virtual:zotero-reads-web-worker" {
  const source: () => string;
  export default source;
}

declare module "virtual:floor-piece" {
  const source: () => string;
  export default source;
}

declare module "virtual:citation-parse-worker" {
  const source: string;
  export default source;
}

declare module "virtual:attachment-store-worker" {
  const source: () => string;
  export default source;
}

let __REPLICA_BENCH_SERVER__: string;
let __DEV__: boolean;
let __WEB_API_URL_OVERRIDE__: boolean;
let __CLOUD_LINE__: "production" | "beta" | "development" | null;
let __LANGUAGE_PACK_DEV_SERVER__: string | undefined;

declare module "virtual:replica-benchmark-digest" {
  const digest: string;
  export default digest;
}
