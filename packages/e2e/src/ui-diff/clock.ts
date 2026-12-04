export const CLOCK_SOURCE = String.raw`
function shiftClock(offset) {
  const RealDate = Date;
  const realNow = RealDate.now.bind(RealDate);
  const now = () => realNow() + offset;
  function ShiftedDate(...args) {
    if (!new.target) return new RealDate(now()).toString();
    return args.length ? new RealDate(...args) : new RealDate(now());
  }
  Object.setPrototypeOf(ShiftedDate, RealDate);
  ShiftedDate.prototype = RealDate.prototype;
  ShiftedDate.now = now;
  globalThis.Date = ShiftedDate;
  const T = globalThis.Temporal;
  if (T && T.Now) {
    const instant = () => T.Instant.fromEpochMilliseconds(now());
    const zoned = (zone) => instant().toZonedDateTimeISO(zone ?? T.Now.timeZoneId());
    Object.assign(T.Now, {
      instant,
      zonedDateTimeISO: zoned,
      plainDateTimeISO: (zone) => zoned(zone).toPlainDateTime(),
      plainDateISO: (zone) => zoned(zone).toPlainDate(),
      plainTimeISO: (zone) => zoned(zone).toPlainTime(),
    });
  }
  const create = URL.createObjectURL;
  const prelude = "(" + shiftClock.toString() + ")(" + offset + ");\n";
  URL.createObjectURL = function (object) {
    if (object instanceof Blob && /javascript/.test(object.type))
      return create.call(URL, new Blob([prelude, object], { type: object.type }));
    return create.call(URL, object);
  };
}
`;

export function clockBootstrap(clockMs: number): string {
  return `(${CLOCK_SOURCE})(${clockMs} - Date.now());`;
}
