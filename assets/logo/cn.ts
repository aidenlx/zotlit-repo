import { createCn, validators } from "cn/config";

const type = [
  "display",
  "title",
  "reading",
  "meta",
  "label-lg",
  "label",
  "label-sm",
  "wordmark",
  "han-title",
  "han-reading",
];

export const cn = createCn({
  extend: {
    classGroups: {
      "font-size": [{ text: type }],
      leading: [{ leading: type }],
      tracking: [{ tracking: type }],
      rounded: [{ rounded: ["control", "card"] }],
      shadow: [
        {
          shadow: [
            "ring",
            "ring-hover",
            "check",
            "check-hover",
            "stamp",
            "stamp-hover",
          ],
        },
      ],
      animate: [{ animate: [validators.isAny] }],
    },
  },
});
