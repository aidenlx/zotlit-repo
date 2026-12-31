import coveredBottomCss from "@zotlit/obsidian-kit/covered-bottom.css?inline";

import { mobileLowerEdge } from "#/obsidian/lower-edge.ts";
import { testHost } from "#test/host.ts";
import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  frame,
  installStyles,
  mountFixture,
  part,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

/** In px, from the Close button of the passage line to the lower end of its pane. */
export interface SpaceUnderClose {
  readonly noKeyboard: number;
  readonly iphoneKeyboard: number;
  readonly androidKeyboard: number;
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

export async function run(): Promise<SpaceUnderClose> {
  installStyles();
  const style = document.createElement("style");
  style.textContent = coveredBottomCss;
  document.head.append(style);
  window.resizeTo(400, 800);
  await until(
    "portrait",
    () => window.matchMedia("(orientation: portrait)").matches,
  );
  using engine = testEngine();
  using mounted = mountFixture(engine, {
    source: bytesSource("paper.pdf", pagesPdf(1)),
    subpath: "#page=1&exact=Words+that+the+page+does+not+have",
    host: {
      ...testHost(),
      platform: { phone: true, touchScreen: true },
      lowerEdge: mobileLowerEdge(document.body),
    },
  });
  const { reader, element } = mounted;
  // Obsidian makes its app shorter by the keyboard.
  element.style.cssText =
    "position: fixed; inset: 0 0 var(--keyboard-height, 0px);";
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  const space = async () => {
    await frame();
    await frame();
    return (
      part(reader, "viewport").getBoundingClientRect().bottom -
      part(reader, "passage-close").getBoundingClientRect().bottom
    );
  };
  const spaceOn = async ({
    platform,
    variables,
  }: (typeof PHONES)[keyof typeof PHONES]) => {
    const { body } = document;
    body.className = `${platform} is-phone is-floating-nav has-native-chrome`;
    for (const [name, value] of Object.entries(variables))
      body.style.setProperty(name, value);
    const measured = await space();
    body.className = "";
    body.removeAttribute("style");
    return measured;
  };
  return {
    noKeyboard: await space(),
    iphoneKeyboard: await spaceOn(PHONES.iphoneKeyboard),
    androidKeyboard: await spaceOn(PHONES.androidKeyboard),
  };
}
