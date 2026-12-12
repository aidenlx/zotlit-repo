import { SWAP_SECONDS } from "./builds.mjs";

/** A ping before the put-back, so that a page that does not answer costs this and not the time of a put-back. */
export const PING_SECONDS = 10;
export const WIFI_SECONDS = 20;
/** From a new start of Obsidian to a visible page. */
export const START_SECONDS = 50;
/** The start command of Obsidian, the last ping of the wait for its page, and the adb calls, which have no limit of their own. */
const SLACK_SECONDS = 60;
/** The longest begin or end of a hold: a ping that the page does not answer, a new start of Obsidian, the wait for its page, and the put-back. The repair of the network runs beside them. */
export const HANDOVER_SECONDS = PING_SECONDS + START_SECONDS + SWAP_SECONDS + SLACK_SECONDS;
