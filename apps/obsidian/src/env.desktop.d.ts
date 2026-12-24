declare module "virtual:zotero-reads-worker" {
  const source: () => string;
  export default source;
}

declare module "virtual:pdf-outline-worker" {
  const source: () => string;
  export default source;
}
