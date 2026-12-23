import type { Node } from "tsrs/ast";
import { SyntaxKind } from "tsrs/ast";
import type { Symbol as TsSymbol, Type } from "tsrs/sync";
import { TypeFlags } from "tsrs/sync";

import type { ProgramRule, RuleFile } from "./zotlit-check.ts";

export const RESEARCH_TEXT_MESSAGES = {
  value:
    "The type of this value can hold a search or a row of the library. Give a number, a literal, failureFacts(error) or logText(format, text) from @zotlit/shared/log-text.",
  reference:
    "Call this function here with its values, so the check can read their types.",
  cast: "Make a LogText with a function of @zotlit/shared/log-text, which holds the text to a form.",
} as const;

const EFFECT_SINK =
  /^Effect\.(?:log(?:Trace|Debug|Info|Warning|Error|Fatal|WithLevel)?|annotateLogs(?:Scoped)?|withLogSpan|fn|annotateCurrentSpan|annotateSpans|withSpan(?:Scoped)?|makeSpan(?:Scoped)?|useSpan)$/u;
const NAMED_TYPES =
  TypeFlags.StringLiteral |
  TypeFlags.NumberLike |
  TypeFlags.BigIntLike |
  TypeFlags.BooleanLike |
  TypeFlags.VoidLike |
  TypeFlags.Null;
const LOG_TEXT_MARK = "~zotlit/LogText";

interface AnyNode extends Node {
  readonly text?: string;
  readonly name?: AnyNode;
  readonly expression?: AnyNode;
  readonly initializer?: AnyNode;
  readonly arguments?: readonly AnyNode[];
  readonly parameters?: readonly AnyNode[];
  readonly elements?: readonly AnyNode[];
  readonly templateSpans?: readonly AnyNode[];
  readonly properties?: readonly AnyNode[];
}

function walk(node: Node, visit: (node: AnyNode) => void): void {
  visit(node);
  node.forEachChild((child) => {
    walk(child, visit);
  });
}

/** Whether the node uses a name, and does not declare or import it. */
const isUse = (node: AnyNode) => {
  if (node.kind === SyntaxKind.PropertyAccessExpression) return true;
  const parent = node.parent as AnyNode;
  return (
    node.kind === SyntaxKind.Identifier &&
    parent.kind !== SyntaxKind.ImportSpecifier &&
    parent.name !== node
  );
};

class SinkCheck {
  readonly #file: RuleFile;

  constructor(file: RuleFile) {
    this.#file = file;
  }

  /** Checks the arguments of each call of a sink, or only the argument at `index`. */
  follow(isSink: (node: AnyNode) => boolean, index?: number): void {
    walk(this.#file.source, (node) => {
      if (!isUse(node) || !isSink(node)) return;
      const call = node.parent as AnyNode;
      if (call.kind !== SyntaxKind.CallExpression || call.expression !== node) {
        this.#file.report(node, RESEARCH_TEXT_MESSAGES.reference);
        return;
      }
      call.arguments?.forEach((value, at) => {
        if (index === undefined || at === index) this.#value(value);
      });
    });
  }

  #value(node: AnyNode): void {
    if (node.kind === SyntaxKind.ObjectLiteralExpression)
      for (const { initializer, expression, name } of node.properties!)
        this.#value((initializer ?? expression ?? name)!);
    else if (node.kind === SyntaxKind.ArrayLiteralExpression)
      node.elements!.forEach((element) => {
        this.#value(element);
      });
    else if (node.kind === SyntaxKind.TemplateExpression)
      for (const { expression } of node.templateSpans!)
        this.#value(expression!);
    else if (
      this.#isOpen(this.#file.checker.getTypeAtLocation(node)) &&
      !this.#followParameter(node)
    )
      this.#file.report(node, RESEARCH_TEXT_MESSAGES.value);
  }

  /** A function of this file that gives its parameter to a log is a log too: its callers show what the value is. */
  #followParameter(node: AnyNode): boolean {
    const parameter = this.#symbol(node)?.declarations[0]?.resolve() as
      | AnyNode
      | undefined;
    if (
      parameter?.kind !== SyntaxKind.Parameter ||
      this.#file.checker.getTypeAtLocation(node).getProperty("stack")
    )
      return false;
    const owner = parameter.parent as AnyNode;
    const name =
      owner.kind === SyntaxKind.FunctionDeclaration
        ? owner.name
        : owner.parent.kind === SyntaxKind.VariableDeclaration
          ? (owner.parent as AnyNode).name
          : undefined;
    const helper = name && this.#symbol(name);
    if (!helper || this.#isExported(helper.name)) return false;
    const index = owner.parameters!.indexOf(parameter);
    this.follow(
      (use) => use.text === name.text && this.#symbol(use)?.id === helper.id,
      index,
    );
    return true;
  }

  #symbol(node: AnyNode): TsSymbol | undefined {
    const { checker } = this.#file;
    return node.parent.kind === SyntaxKind.ShorthandPropertyAssignment
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : checker.getSymbolAtLocation(node);
  }

  #isExported(name: string): boolean {
    const { checker, source } = this.#file;
    const module = checker.getSymbolAtLocation(source);
    return (
      module !== undefined &&
      checker.getMemberInModuleExports(module, name) !== undefined
    );
  }

  /** Whether the type leaves open which text a value holds. */
  #isOpen(type: Type): boolean {
    const { checker } = this.#file;
    if ((type.flags & NAMED_TYPES) !== 0) return false;
    if (type.isUnionType() || type.isTemplateLiteralType())
      return type.getTypes().some((part) => this.#isOpen(part));
    if (type.getProperty(LOG_TEXT_MARK)) return false;
    if (!type.isObjectType()) return true;
    if (type.getSymbol()?.name === "Redacted") return false;
    const held =
      type.isTypeReference() && checker.isArrayLikeType(type)
        ? checker.getTypeArguments(type)
        : [
            ...type.getIndexInfos().map((info) => info.valueType),
            ...type
              .getProperties()
              .map((property) => checker.getTypeOfSymbol(property)),
          ];
    return held.some((part) => this.#isOpen(part));
  }
}

/**
 * A secret has a name that a check can look for, and research text has none.
 * So the type decides: a log, a span or an abort reason takes a value only when
 * its type names each text that it can hold.
 */
export const researchTextSink = (
  scope: Pick<ProgramRule, "files" | "excludeFiles">,
): ProgramRule => ({
  ...scope,
  name: "research-text-sink",
  check(file) {
    const { checker, source } = file;
    new SinkCheck(file).follow(
      (node) =>
        EFFECT_SINK.test(file.effectName(node) ?? "") ||
        node.text === "logLibrary" ||
        (node.name?.text === "abort" &&
          checker.getTypeAtLocation(node.expression!).getSymbol()?.name ===
            "DurableObjectState"),
    );
    walk(source, (node) => {
      if (
        node.kind === SyntaxKind.AsExpression &&
        checker.getTypeAtLocation(node).getProperty(LOG_TEXT_MARK)
      )
        file.report(node, RESEARCH_TEXT_MESSAGES.cast);
    });
  },
});
