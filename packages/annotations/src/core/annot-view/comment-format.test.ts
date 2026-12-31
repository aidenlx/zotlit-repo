// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { htmlToComment } from "./comment-format.ts";

describe("htmlToComment", () => {
  const parse = (html: string) =>
    new DOMParser().parseFromString(html, "text/html").body;

  it("keeps the four formats and maps strong and em", () => {
    expect(
      htmlToComment(
        parse(
          '<p>H<sub>2</sub>O is <strong class="x">very</strong> <em>wet</em></p>',
        ),
      ),
    ).toBe("H<sub>2</sub>O is <b>very</b> <i>wet</i>");
  });

  it("turns breaks and blocks into single line breaks", () => {
    expect(
      htmlToComment(
        parse("<div>one<br>two</div>\n  <p>three</p><ul><li>four</li></ul>"),
      ),
    ).toBe("one\ntwo\nthree\nfour");
  });

  it("drops links, scripts, and whitespace-only pairs", () => {
    expect(
      htmlToComment(
        parse('<a href="x">link</a><script>bad()</script><b> </b>end'),
      ),
    ).toBe("link end");
  });
});
