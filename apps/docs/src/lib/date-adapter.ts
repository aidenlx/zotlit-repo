export function utcDay(date: Date): string {
  return Temporal.Instant.fromEpochMilliseconds(date.getTime())
    .toZonedDateTimeISO("UTC")
    .toPlainDate()
    .toString();
}

export async function lastCommitDay(page: {
  data: { load(): Promise<{ lastModified?: Date }> };
}): Promise<string | undefined> {
  const { lastModified } = await page.data.load();
  return lastModified && utcDay(lastModified);
}

export function feedDate(isoDay: string): Date {
  return new Date(
    Temporal.PlainDate.from(isoDay).toZonedDateTime("UTC").epochMilliseconds,
  );
}
