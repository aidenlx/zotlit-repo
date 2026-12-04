import { createCn, validators } from "cn/config";

const shadow = [
  {
    shadow: [
      "outline",
      "outline-hover",
      "outline-error",
      "focus",
      "focus-inset",
    ],
  },
];

export const cn = createCn({
  prefix: "zt",
  extend: {
    classGroups: {
      shadow,
      ease: [{ ease: ["divider"] }],
      tracking: [{ tracking: ["label"] }],
      leading: [{ leading: ["title"] }],
      animate: [{ animate: [validators.isAny] }],
    },
  },
});
