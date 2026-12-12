export const FETCH_FAILURES = [
  ["Obsidian on desktop (Chromium fetch in Electron)", new TypeError("Failed to fetch")],
  ["Obsidian on Android (Chromium fetch in the WebView)", new TypeError("Failed to fetch")],
  ["Obsidian on iOS (WebKit fetch)", new TypeError("Load failed")],
] as const;
