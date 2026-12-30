export function linktextTitle(linktext: string): string {
  return linktext
    .split("#")
    .filter((segment) => segment !== "")
    .join(" > ")
    .trim();
}

export function markdownLinktext(destination: string): string | null {
  if (destination === "") return null;
  if (destination.includes(":") && !/^\.\.?\//u.test(destination)) return null;
  try {
    return decodeURIComponent(destination);
  } catch {
    return destination;
  }
}
