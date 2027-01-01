import type { CitationFragment } from "#worker/citation-fragment.ts";

export interface CitationFragmentFixture {
  name: string;
  fragment: string | null;
  details?: CitationFragment;
  error?: string;
  plain?: string;
}

export const CITATION_FRAGMENT_FIXTURES: readonly CitationFragmentFixture[] = [
  {
    name: "no fragment",
    fragment: null,
  },
  {
    name: "locator",
    fragment: "locator=33",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: "33",
      suffix: null,
    },
    plain: "(Doe 2020, 33)",
  },
  {
    name: "label and locator",
    fragment: "label=chapter&locator=3",
    details: {
      mode: "normal",
      prefix: null,
      label: "chapter",
      locator: "3",
      suffix: null,
    },
    plain: "(Doe 2020, chap. 3)",
  },
  {
    name: "prefix, locator and suffix",
    fragment:
      "prefix=see%20also&label=chapter&locator=3&suffix=for%20context",
    details: {
      mode: "normal",
      prefix: "see also",
      label: "chapter",
      locator: "3",
      suffix: "for context",
    },
    plain: "(see also Doe 2020, chap. 3, for context)",
  },
  {
    name: "suppress-author",
    fragment: "mode=suppress-author&locator=7",
    details: {
      mode: "suppress-author",
      prefix: null,
      label: null,
      locator: "7",
      suffix: null,
    },
    plain: "(2020, 7)",
  },
  {
    name: "author-in-text",
    fragment: "mode=author-in-text&locator=33",
    details: {
      mode: "author-in-text",
      prefix: null,
      label: null,
      locator: "33",
      suffix: null,
    },
    plain: "Doe (2020, 33)",
  },
  {
    name: "author-in-text without locator",
    fragment: "mode=author-in-text",
    details: {
      mode: "author-in-text",
      prefix: null,
      label: null,
      locator: null,
      suffix: null,
    },
    plain: "Doe (2020)",
  },
  {
    name: "explicit normal mode",
    fragment: "mode=normal&locator=33",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: "33",
      suffix: null,
    },
    plain: "(Doe 2020, 33)",
  },
  {
    name: "percent-encoded locator",
    fragment: "locator=6%2F7",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: "6/7",
      suffix: null,
    },
    plain: "(Doe 2020, 6/7)",
  },
  {
    name: "equals inside a value",
    fragment: "suffix=a=b",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: null,
      suffix: "a=b",
    },
    plain: "(Doe 2020, a=b)",
  },
  {
    name: "suffix only",
    fragment: "suffix=for%20context",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: null,
      suffix: "for context",
    },
    plain: "(Doe 2020, for context)",
  },
  {
    name: "prefix only",
    fragment: "prefix=see",
    details: {
      mode: "normal",
      prefix: "see",
      label: null,
      locator: null,
      suffix: null,
    },
    plain: "(see Doe 2020)",
  },
  {
    name: "prefix and locator",
    fragment: "prefix=see%20also&locator=40",
    details: {
      mode: "normal",
      prefix: "see also",
      label: null,
      locator: "40",
      suffix: null,
    },
    plain: "(see also Doe 2020, 40)",
  },
  {
    name: "suppress-author without locator",
    fragment: "mode=suppress-author",
    details: {
      mode: "suppress-author",
      prefix: null,
      label: null,
      locator: null,
      suffix: null,
    },
    plain: "(2020)",
  },
  {
    name: "author-in-text locator and suffix",
    fragment: "mode=author-in-text&locator=62&suffix=for%20context",
    details: {
      mode: "author-in-text",
      prefix: null,
      label: null,
      locator: "62",
      suffix: "for context",
    },
    plain: "Doe (2020, 62, for context)",
  },
  {
    name: "suppress-author suffix only",
    fragment: "mode=suppress-author&suffix=for%20context",
    details: {
      mode: "suppress-author",
      prefix: null,
      label: null,
      locator: null,
      suffix: "for context",
    },
    plain: "(2020, for context)",
  },
  {
    name: "accented locator",
    fragment: "locator=%C3%A9",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: "é",
      suffix: null,
    },
    plain: "(Doe 2020, é)",
  },
  {
    name: "cyrillic locator",
    fragment: "locator=%D0%BF",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: "п",
      suffix: null,
    },
    plain: "(Doe 2020, п)",
  },
  {
    name: "euro sign in a locator",
    fragment: "locator=%E2%82%AC",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: "€",
      suffix: null,
    },
    plain: "(Doe 2020, €)",
  },
  {
    name: "ideographic space alone is edge whitespace",
    fragment: "locator=%E3%80%80",
    error: '"locator" has leading or trailing whitespace',
  },
  {
    name: "raw Chinese text in a suffix",
    fragment: "suffix=研究",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: null,
      suffix: "研究",
    },
    plain: "(Doe 2020, 研究)",
  },
  {
    name: "percent-encoded Chinese text in a suffix",
    fragment: "suffix=%E7%A0%94%E7%A9%B6",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: null,
      suffix: "研究",
    },
    plain: "(Doe 2020, 研究)",
  },
  {
    name: "single raw accented letter in a suffix",
    fragment: "suffix=à",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: null,
      suffix: "à",
    },
    plain: "(Doe 2020, à)",
  },
  {
    name: "raw accented letter before another letter",
    fragment: "suffix=àx",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: null,
      suffix: "àx",
    },
    plain: "(Doe 2020, àx)",
  },
  {
    name: "interior ideographic space in a suffix",
    fragment: "suffix=a%E3%80%80b",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: null,
      suffix: "a\u3000b",
    },
    plain: "(Doe 2020, a b)",
  },
  {
    name: "interior non-breaking space in a suffix",
    fragment: "suffix=a%C2%A0b",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: null,
      suffix: "a\u00A0b",
    },
    plain: "(Doe 2020, a b)",
  },
  {
    name: "leading byte order mark is kept in a suffix",
    fragment: "suffix=%EF%BB%BFtext",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: null,
      suffix: "\uFEFFtext",
    },
    plain: "(Doe 2020, text)",
  },
  {
    name: "empty fragment",
    fragment: "",
    error: "the Citation Fragment is empty",
  },
  {
    name: "parameter without equals",
    fragment: "locator",
    error: '"locator" is missing its "="',
  },
  {
    name: "empty value",
    fragment: "locator=",
    error: '"locator" has an empty value',
  },
  {
    name: "unknown parameter",
    fragment: "page=33",
    error: '"page" is not a Citation Fragment parameter',
  },
  {
    name: "duplicate parameter",
    fragment: "locator=1&locator=2",
    error: '"locator" appears more than once',
  },
  {
    name: "empty parameter name",
    fragment: "=33",
    error: '"=33" has an empty parameter name',
  },
  {
    name: "malformed percent encoding",
    fragment: "locator=%zz",
    error: '"locator" has malformed percent encoding',
  },
  {
    name: "bare percent at the end",
    fragment: "locator=33%",
    error: '"locator" has malformed percent encoding',
  },
  {
    name: "invalid UTF-8 after decoding",
    fragment: "locator=%FF",
    error: '"locator" has invalid UTF-8 after decoding',
  },
  {
    name: "truncated UTF-8 after decoding",
    fragment: "locator=%C3",
    error: '"locator" has invalid UTF-8 after decoding',
  },
  {
    name: "encoded surrogate is invalid UTF-8",
    fragment: "suffix=%ED%A0%80",
    error: '"suffix" has invalid UTF-8 after decoding',
  },
  {
    name: "overlong encoding is invalid UTF-8",
    fragment: "suffix=%C0%AF",
    error: '"suffix" has invalid UTF-8 after decoding',
  },
  {
    name: "code point above the Unicode limit is invalid UTF-8",
    fragment: "suffix=%F4%90%80%80",
    error: '"suffix" has invalid UTF-8 after decoding',
  },
  {
    name: "unsupported mode",
    fragment: "mode=narrative",
    error: '"mode" does not support "narrative"',
  },
  {
    name: "unsupported label",
    fragment: "label=slide&locator=3",
    error: '"label" does not support "slide"',
  },
  {
    name: "label without locator",
    fragment: "label=chapter",
    error: '"label" needs a "locator"',
  },
  {
    name: "prefix with author-in-text",
    fragment: "mode=author-in-text&prefix=see",
    error:
      '"prefix" does not combine with mode=author-in-text; keep the introduction outside the link',
  },
  {
    name: "trailing whitespace",
    fragment: "locator=33%20",
    error: '"locator" has leading or trailing whitespace',
  },
  {
    name: "leading whitespace",
    fragment: "prefix=see%20",
    error: '"prefix" has leading or trailing whitespace',
  },
  {
    name: "leading newline counts as whitespace",
    fragment: "prefix=%0A",
    error: '"prefix" has leading or trailing whitespace',
  },
  {
    name: "line break",
    fragment: "locator=a%0Ab",
    error: '"locator" has a line break',
  },
  {
    name: "non-breaking space at the end",
    fragment: "locator=1%20%C2%A0",
    error: '"locator" has leading or trailing whitespace',
  },
  {
    name: "percent-encoded accented letter at the end of a suffix",
    fragment: "suffix=voil%C3%A0",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: null,
      suffix: "voilà",
    },
    plain: "(Doe 2020, voilà)",
  },
  {
    name: "dagger at the end of a suffix",
    fragment: "suffix=x%E2%80%A0",
    details: {
      mode: "normal",
      prefix: null,
      label: null,
      locator: null,
      suffix: "x†",
    },
    plain: "(Doe 2020, x†)",
  },
  {
    name: "next line alone is edge whitespace",
    fragment: "suffix=%C2%85",
    error: '"suffix" has leading or trailing whitespace',
  },
  {
    name: "interior next line is a line break",
    fragment: "suffix=a%C2%85b",
    error: '"suffix" has a line break',
  },
  {
    name: "interior line separator is a line break",
    fragment: "suffix=a%E2%80%A8b",
    error: '"suffix" has a line break',
  },
  {
    name: "interior paragraph separator is a line break",
    fragment: "suffix=a%E2%80%A9b",
    error: '"suffix" has a line break',
  },
  {
    name: "trailing line separator is edge whitespace",
    fragment: "suffix=a%E2%80%A8",
    error: '"suffix" has leading or trailing whitespace',
  },
  {
    name: "interior C1 control character",
    fragment: "suffix=a%C2%80b",
    error: '"suffix" has a control character',
  },
  {
    name: "interior delete control character",
    fragment: "suffix=a%7Fb",
    error: '"suffix" has a control character',
  },
  {
    name: "control character",
    fragment: "locator=a%01b",
    error: '"locator" has a control character',
  },
  {
    name: "null byte",
    fragment: "locator=%00",
    error: '"locator" has a control character',
  },
  {
    name: "empty mode value",
    fragment: "mode=",
    error: '"mode" has an empty value',
  },
  {
    name: "duplicate mode",
    fragment: "mode=normal&mode=author-in-text",
    error: '"mode" appears more than once',
  },
];
