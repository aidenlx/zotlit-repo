interface Registry {
  readonly items: readonly { readonly files?: readonly { path: string }[] }[];
}

export function listsComponent(registry: string, path: string): boolean {
  return (JSON.parse(registry) as Registry).items.some(({ files }) =>
    files?.some((file) => file.path === path),
  );
}
