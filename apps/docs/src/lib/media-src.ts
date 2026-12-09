export function mediaSrc(path: string): string {
  return __MEDIA_URLS__[path] ?? path;
}

const markdownMediaLink = /\]\((\/img\/[^)\s]+)/g;

export function mediaMarkdownLinks(markdown: string): string {
  return markdown.replaceAll(
    markdownMediaLink,
    (link, path: string) => `](${mediaSrc(path)}`,
  );
}
