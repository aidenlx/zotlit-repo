import coveredBottomCss from "@zotlit/obsidian-kit/covered-bottom.css?inline";

import { mobileLowerEdge } from "#/obsidian/lower-edge.ts";
import { namedTool } from "#test/contributions.ts";
import { testHost } from "#test/host.ts";
import { bytesSource, pagesPdf } from "#test/pdf.ts";
import {
  effectsRun,
  installStyles,
  mountFixture,
  part,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

interface SpaceAtEdge {
  readonly noKeyboard: number;
  readonly iphoneKeyboard: number;
  readonly androidKeyboard: number;
}

export interface SpacesAtEdge {
  readonly underPassageClose: SpaceAtEdge;
  readonly underToolsDone: SpaceAtEdge;
  readonly besideToolsDoneOnSide: SpaceAtEdge;
  readonly pageRow: SpaceAtEdge;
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

export async function run(): Promise<SpacesAtEdge> {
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
  const spaceAt = async (edge: "bottom" | "right", control: string) => {
    await effectsRun();
    return (
      part(reader, "viewport").getBoundingClientRect()[edge] -
      part(reader, control).getBoundingClientRect()[edge]
    );
  };
  const spacesAt = async (
    ...at: Parameters<typeof spaceAt>
  ): Promise<SpaceAtEdge> => {
    const typingOn = async ({
      platform,
      variables,
    }: (typeof PHONES)[keyof typeof PHONES]) => {
      const { body } = document;
      body.className = `${platform} is-phone is-floating-nav has-native-chrome`;
      for (const [name, value] of Object.entries(variables))
        body.style.setProperty(name, value);
      const space = await spaceAt(...at);
      body.className = "";
      body.removeAttribute("style");
      return space;
    };
    return {
      noKeyboard: await spaceAt(...at),
      iphoneKeyboard: await typingOn(PHONES.iphoneKeyboard),
      androidKeyboard: await typingOn(PHONES.androidKeyboard),
    };
  };
  const shown = (name: string) => () =>
    reader.root.querySelector(`[data-zpr-part="${name}"]`) !== null;

  const underPassageClose = await spacesAt("bottom", "passage-close");
  part(reader, "passage-close").click();
  await until("the page number", shown("page-number"));
  part(reader, "page-number").click();
  await until("the page row", shown("page-close"));
  const pageRow = await spacesAt("bottom", "page-close");
  part(reader, "page-close").click();
  reader.contribute("tools", [
    namedTool("highlight", { blocked: null, held: () => {} }),
  ]);
  await until("the Tools button", shown("tools"));
  part(reader, "tools").click();
  await until("the row of the tools", shown("tools-done"));
  const underToolsDone = await spacesAt("bottom", "tools-done");
  window.resizeTo(800, 400);
  await until(
    "landscape",
    () => window.matchMedia("(orientation: landscape)").matches,
  );
  return {
    pageRow,
    underPassageClose,
    underToolsDone,
    besideToolsDoneOnSide: await spacesAt("right", "tools-done"),
  };
}
