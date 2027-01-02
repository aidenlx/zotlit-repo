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
  const script: import("@zotlit/resource-pack/script.ts").PackScript;
  export default script;
}

declare module "virtual:floor-piece" {
  const source: () => string;
  export default source;
}

declare module "virtual:language-packs" {
  const packs: Readonly<
    Record<string, import("@zotlit/resource-pack/script.ts").PackScript>
  >;
  export default packs;
}

declare module "virtual:citation-parse-worker" {
  const script: import("@zotlit/resource-pack/script.ts").PackScript;
  export default script;
}

declare module "virtual:citation-engine-worker" {
  const script: import("@zotlit/resource-pack/script.ts").PackScript;
  export default script;
}

declare module "virtual:webp-encoder-worker" {
  const script: import("@zotlit/resource-pack/script.ts").PackScript;
  export default script;
}

declare module "virtual:attachment-store-worker" {
  const script: import("@zotlit/resource-pack/script.ts").PackScript;
  export default script;
}

let __REPLICA_BENCH_SERVER__: string;
let __DEV__: boolean;
let __WEB_API_URL_OVERRIDE__: boolean;

declare module "virtual:replica-benchmark-digest" {
  const digest: string;
  export default digest;
}
