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
