import type { Rule } from "./oxlint-ast.ts";

interface MemberNode {
  readonly accessibility?: string | null;
  readonly kind?: string;
}

export const noTsPrivate: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow the TypeScript private modifier on a class member other than the constructor.",
    },
    messages: {
      tsPrivate:
        "Declare internal state as an ECMAScript private member (#name), which stays private at runtime.",
    },
    schema: [],
  },
  create(context) {
    const check = (node: unknown) => {
      const member = node as MemberNode;
      if (member.accessibility === "private" && member.kind !== "constructor")
        context.report({ node: node as never, messageId: "tsPrivate" });
    };
    return {
      PropertyDefinition: check,
      MethodDefinition: check,
      AccessorProperty: check,
    };
  },
};

export default {
  meta: { name: "zotlit-classes" },
  rules: { "no-ts-private": noTsPrivate },
};
