import { DateValue, getLanguage, RenderContext } from "obsidian";

/** The text of an ISO 8601 date, or date and time, in the Date format and the 24-hour choice of Obsidian. A time with a UTC offset shows as local time. Another text stays as it is. */
export function isoDateText(iso: string): string {
  const value = DateValue.parseFromString(iso);
  if (!value) return iso;
  const el = createSpan();
  value.renderTo(el, new RenderContext());
  return el.textContent;
}

export function dateText(date: Temporal.PlainDate | Temporal.Instant): string {
  const day =
    date instanceof Temporal.Instant ? local(date).toPlainDate() : date;
  return isoDateText(day.toString());
}

export function dateTimeText(instant: Temporal.Instant): string {
  return isoDateText(instant.toString());
}

/** Obsidian has no format for a time alone, so this takes only the 24-hour choice from it: 1:00 and 13:00 show the same digits on a 12-hour clock. */
export function timeText(instant: Temporal.Instant): string {
  const digits = (time: string) =>
    isoDateText(`2000-01-01T${time}`).replaceAll(/\P{Nd}/gu, "");
  return local(instant).toLocaleString(getLanguage(), {
    timeStyle: "short",
    hourCycle: digits("01:00") === digits("13:00") ? "h12" : "h23",
  });
}

const local = (instant: Temporal.Instant) =>
  instant.toZonedDateTimeISO(Temporal.Now.timeZoneId());
