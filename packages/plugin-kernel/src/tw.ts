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

/**
 * The `cn` package builds its merge engine at the first `cn` call, so the
 * plugin start leaves the engine and these values unbuilt.
 */
export function lazyClasses<A>(make: () => A): () => A {
  let made: { readonly value: A } | undefined;
  return () => (made ??= { value: make() }).value;
}
