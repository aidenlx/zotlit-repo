const SCANNED_CODE_UNITS_PER_STEP = 16;
const STEPS_PER_CALENDAR_OPERATION = 64;

export const observed = {
  visits: 0,
  characters: 0,
  regex: 0,
  written: 0,
  dates: 0,
  visit<T>(value: T): T {
    this.visits++;
    return value;
  },
  scan<T>(value: T): T {
    if (typeof value === "string") this.characters += value.length;
    else if (Array.isArray(value)) this.visits += value.length;
    return value;
  },
  output<T>(value: T): T {
    if (typeof value === "string" || Array.isArray(value))
      this.written += value.length;
    return value;
  },
  temporal<T>(value: T): T {
    if (
      value instanceof Temporal.Duration ||
      value instanceof Temporal.PlainDate ||
      value instanceof Temporal.Instant ||
      value instanceof Temporal.ZonedDateTime
    )
      this.dates++;
    return value;
  },
  reset() {
    this.visits = this.characters = this.regex = this.written = this.dates = 0;
  },
  total() {
    return (
      this.visits +
      this.written +
      Math.ceil(this.characters / SCANNED_CODE_UNITS_PER_STEP) +
      this.regex +
      STEPS_PER_CALENDAR_OPERATION * this.dates
    );
  },
};
