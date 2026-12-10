export async function lastCommitDay(page: {
  data: { load(): Promise<{ lastModified?: Date }> };
}): Promise<string | undefined> {
  const { lastModified } = await page.data.load();
  return lastModified
    ? Temporal.Instant.fromEpochMilliseconds(lastModified.getTime())
        .toZonedDateTimeISO("UTC")
        .toPlainDate()
        .toString()
    : undefined;
}

export function feedDate(isoDay: string): Date {
  return new Date(
    Temporal.PlainDate.from(isoDay).toZonedDateTime("UTC").epochMilliseconds,
  );
}
