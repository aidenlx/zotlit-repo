// PROTOTYPE. Zotero's own icons, as masks: some have a fixed color that is too light for a small icon. The rest are drawn like them; Zotero 9 has no account icon.
const SKIN = "chrome://zotero/skin";

const ZOTERO = {
  success: `${SKIN}/20/universal/success.svg`,
  error: `${SKIN}/20/universal/error.svg`,
  sync: `${SKIN}/20/universal/sync.svg`,
  checkmark: `${SKIN}/20/universal/checkmark.svg`,
  chevron: `${SKIN}/16/universal/chevron-12.svg`,
  copy: `${SKIN}/16/universal/duplicate.svg`,
  cross: `${SKIN}/16/universal/cross.svg`,
  down: `${SKIN}/16/universal/down.svg`,
  tick: `${SKIN}/16/universal/tick.svg`,
  trash: `${SKIN}/16/universal/trash.svg`,
  group: `${SKIN}/16/universal/group.svg`,
  "open-in": `${SKIN}/16/universal/new-tab.svg`,
} as const;

const OWN = {
  account:
    "M2.6 18.4a7.4 7.4 0 0 1 14.8 0zM10 1.6a3.4 3.4 0 1 0 0 6.8 3.4 3.4 0 0 0 0-6.8z",
  warning: "M10 2.6 1.6 17.4h16.8zM10 8v4.6M10 14.4v.9",
  clock: "M10 1.9a8.1 8.1 0 1 0 0 16.2 8.1 8.1 0 0 0 0-16.2zM10 5.5V10l3 2",
  phone:
    "M6.6 1.6h6.8a1.5 1.5 0 0 1 1.5 1.5v13.8a1.5 1.5 0 0 1-1.5 1.5H6.6a1.5 1.5 0 0 1-1.5-1.5V3.1a1.5 1.5 0 0 1 1.5-1.5zM8.5 15.5h3",
  computer: "M4.4 3.6h11.2a1 1 0 0 1 1 1v8.8H3.4V4.6a1 1 0 0 1 1-1zM1 16.2h18",
  cloud:
    "M5.6 15.9a3.9 3.9 0 0 1-.5-7.8 5.1 5.1 0 0 1 9.8-.6 4.2 4.2 0 0 1-.4 8.4z",
  both: "M1 10h18M4.5 6.5 1 10l3.5 3.5M15.5 6.5 19 10l-3.5 3.5",
  swap: "M2 6.5h15M13.5 3 17 6.5 13.5 10M18 13.5H3M6.5 10 3 13.5 6.5 17",
} as const;

export type IconName = keyof typeof ZOTERO | keyof typeof OWN;

const isOwn = (name: IconName): name is keyof typeof OWN => name in OWN;

export function Icon({ name, class: look }: { name: IconName; class: string }) {
  if (isOwn(name))
    return (
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        stroke-width="1.25"
        stroke-linejoin="round"
        class={`zt:shrink-0 ${look}`}
      >
        <path d={OWN[name]} />
      </svg>
    );
  return (
    <span
      aria-hidden="true"
      class={`zt:block zt:shrink-0 zt:bg-current zt:forced-color-adjust-none ${look}`}
      style={{ mask: `url("${ZOTERO[name]}") center / contain no-repeat` }}
    />
  );
}
