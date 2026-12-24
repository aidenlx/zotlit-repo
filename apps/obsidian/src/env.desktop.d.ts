declare module "virtual:zotero-reads-worker" {
  const source: () => string;
  export default source;
}

declare module "virtual:pdf-outline-worker" {
  const source: () => string;
  export default source;
}

let __MIN_ELECTRON_VERSION__: string;
