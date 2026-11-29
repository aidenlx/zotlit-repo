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
    classGroups: { shadow, animate: [{ animate: [validators.isAny] }] },
  },
});
