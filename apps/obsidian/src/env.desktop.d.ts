declare module "virtual:zotero-reads-worker" {
  const script: import("@zotlit/resource-pack/script.ts").PackScript;
  export default script;
}

declare module "virtual:pdf-outline-worker" {
  const script: import("@zotlit/resource-pack/script.ts").PackScript;
  export default script;
}

declare module "virtual:citation-engine-worker" {
  const script: import("@zotlit/resource-pack/script.ts").PackScript;
  export default script;
}

declare module "virtual:pandoc-filter" {
  const script: import("@zotlit/resource-pack/script.ts").PackScript;
  export default script;
}
