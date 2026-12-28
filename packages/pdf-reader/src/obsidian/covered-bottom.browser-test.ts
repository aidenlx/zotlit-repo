import coveredBottomCss from "@zotlit/obsidian-kit/covered-bottom.css?inline";

import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  addStyle,
  installStyles,
  mountFixture,
  part,
  testEngine,
  within,
} from "#test/reader.ts";

/** In px, from the passage bar to the lower and the right edge of its pane. */
export interface Space {
  readonly under: number;
  readonly right: number;
}

export interface SpaceAroundBar {
  readonly desktop: Space;
  readonly iphoneKeyboard: Space;
  readonly androidKeyboard: Space;
}

/** What Obsidian 1.16.2 sets while the keyboard is open, read on an iPhone SE and a Pixel 7a. */
const PHONES = {
  iphoneKeyboard: {
    platform: "is-ios",
    variables: {
      "--keyboard-height": "233px",
      "--view-bottom-spacing": "52px",
      "--native-toolbar-clearance": "76px",
    },
  },
  androidKeyboard: {
    platform: "is-android",
    variables: {
      "--keyboard-height": "336px",
      "--view-bottom-spacing": "64px",
      "--size-4-4": "16px",
    },
  },
};

export async function run(): Promise<SpaceAroundBar> {
  installStyles();
  const style = document.createElement("style");
  style.textContent = coveredBottomCss;
  document.head.append(style);
  using engine = testEngine();
  using mounted = mountFixture(engine, {
    source: bytesSource("paper.pdf", pagesPdf(1)),
    subpath: "#page=1&exact=Words+that+the+page+does+not+have",
  });
  const { reader } = mounted;
  addStyle(mounted.element, "width: 340px;");
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  const space = () => {
    const pane = part(reader, "viewport").getBoundingClientRect();
    const bar = part(reader, "passage-bar").getBoundingClientRect();
    return { under: pane.bottom - bar.bottom, right: pane.right - bar.right };
  };
  const spaceOn = ({
    platform,
    variables,
  }: (typeof PHONES)[keyof typeof PHONES]) => {
    const { body } = document;
    body.className = `${platform} is-phone is-floating-nav has-native-chrome`;
    for (const [name, value] of Object.entries(variables))
      body.style.setProperty(name, value);
    const measured = space();
    body.className = "";
    body.removeAttribute("style");
    return measured;
  };
  return {
    desktop: space(),
    iphoneKeyboard: spaceOn(PHONES.iphoneKeyboard),
    androidKeyboard: spaceOn(PHONES.androidKeyboard),
  };
}
