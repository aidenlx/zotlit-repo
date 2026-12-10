export function currentYear() {
  return new Date().getFullYear();
}

export function formatReleaseDate(
  isoDay: string,
  { locale = "en" }: { locale?: string } = {},
) {
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(new Date(`${isoDay}T00:00:00Z`));
}

export function formatReleaseInstant(
  iso: string,
  { locale = "en" }: { locale?: string } = {},
) {
  return new Intl.DateTimeFormat(locale === "zh-CN" ? "zh-CN" : "en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(iso));
}
