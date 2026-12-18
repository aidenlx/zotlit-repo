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
  // Count native scans in 16-code-unit blocks and calendar operations as
  // 64 scalar steps. These relative weights stay fixed across hosts.
  total() {
    return (
      this.visits +
      this.written +
      Math.ceil(this.characters / 16) +
      this.regex +
      64 * this.dates
    );
  },
};
