export const ACCESS_TOKEN_SECONDS = 60 * 60;

export const REFRESH_REUSE_SECONDS = 10;

export const CLOCK_TOLERANCE_SECONDS = 30;

// The life of a signed file address. The plugin asks again when one expires,
// so a short life costs one api request per period of reading, and a leaked
// address reads its one file for at most this long.
export const FILE_ADDRESS_SECONDS = 15 * 60;
