import type {
  ContractAdditionalMembers,
  ContractExample,
  ContractLiteral,
  ContractMember,
  ContractNamedType,
  ContractObject,
  ContractRef,
  ContractStringified,
  ContractType,
} from "#contract/ir.ts";
import type {
  InterfaceDeclaration,
  JSDoc,
  JSDocTag,
  Node,
  TypeNode,
} from "typescript/ast";
import {
  getTextOfJSDocComment,
  isArrayTypeNode,
  isConditionalTypeNode,
  isIndexedAccessTypeNode,
  isIndexSignatureDeclaration,
  isInterfaceDeclaration,
  isIntersectionTypeNode,
  isLiteralTypeNode,
  isNumericLiteral,
  isParenthesizedTypeNode,
  isPropertySignatureDeclaration,
  isSignatureDeclaration,
  isStringLiteral,
  isTypeAliasDeclaration,
  isTypeOperatorNode,
  isTypeReferenceNode,
  isUnionTypeNode,
} from "typescript/ast";
import { SyntaxKind } from "typescript/ast";
import type {
  Checker,
  NodeHandle,
  Project,
  Signature,
  Type,
  Symbol as TypeSymbol,
} from "typescript/sync";
import {
  IndexKind,
  SignatureKind,
  SymbolFlags,
  TypeFlags,
  TypeFormatFlags,
} from "typescript/sync";

import { regex } from "@zotlit/config/regex";

const TEMPORAL_LIB = "lib.esnext.temporal.d.ts";

const DROPPED_MEMBER = "toString";

const FILTER_TAG = "ztFilter";

const INERT_TAG = "ztInert";

export const TEMPLATE_ITEM_BASE_DATA = "TemplateItemBaseData";

const FILTER_NAME = /^[a-z][a-z0-9_]*$/;

const FENCE = "```";

const EXAMPLE_FENCE = regex(
  `^${FENCE}(?<lang>[a-z0-9-]*)\n(?<code>.*?)\n?${FENCE}$`,
  "s",
);

const TYPE_TEXT_FLAGS =
  TypeFormatFlags.UseTypeOfFunction |
  TypeFormatFlags.NoTruncation |
  TypeFormatFlags.UseFullyQualifiedType |
  TypeFormatFlags.WriteTypeArgumentsOfSignature |
  TypeFormatFlags.UseAliasDefinedOutsideCurrentScope;

const WALKING: ContractNamedType = { kind: "object", members: [] };

interface NamedType {
  name: string;
  declaration: Node;
}

/** The type arguments of an alias being expanded, by type parameter name. */
type Substitution = ReadonlyMap<string, WrittenArgument>;

interface WrittenArgument {
  node: TypeNode;
  substitution: Substitution;
}

const NO_SUBSTITUTION: Substitution = new Map();

export class ContractExtractor {
  readonly #srcDir: string;
  readonly #project: Project;
  readonly #checker: Checker;
  readonly #types = new Map<string, ContractNamedType>();
  readonly #registered = new Map<string, string>();

  constructor(srcDir: string, project: Project) {
    this.#srcDir = srcDir;
    this.#project = project;
    this.#checker = project.checker;
  }

  get types(): Record<string, ContractNamedType> {
    return Object.fromEntries(this.#types);
  }

  addRoot(declaration: InterfaceDeclaration): string {
    return this.#register(this.#checker.getTypeAtLocation(declaration), {
      name: declaration.name.text,
      declaration,
    }).name;
  }

  #text(type: Type): string {
    return this.#checker.typeToString(type, undefined, TYPE_TEXT_FLAGS);
  }

  #resolve(handle: NodeHandle | undefined): Node | undefined {
    return handle?.resolve(this.#project);
  }

  #register(type: Type, named: NamedType, written?: TypeNode): ContractRef {
    const identity = this.#text(type);
    const registered = this.#registered.get(named.name);
    if (registered === undefined) {
      this.#registered.set(named.name, identity);
      this.#types.set(named.name, WALKING);
      this.#types.set(
        named.name,
        this.#define(type, named.declaration, written),
      );
    } else if (registered !== identity) {
      throw new Error(
        `Two contract types claim the name ${named.name}: ${registered} and ${identity}`,
      );
    }
    return { kind: "ref", name: named.name };
  }

  #define(
    type: Type,
    declaration: Node,
    written: TypeNode | undefined,
  ): ContractNamedType {
    const description = jsDocOf(declaration);
    if (isUnion(type)) {
      return {
        kind: "union",
        description,
        options:
          declaredLiteralOptions(declaration) ??
          this.#options(
            type,
            declaration,
            written ??
              (isTypeAliasDeclaration(declaration)
                ? declaration.type
                : undefined),
          ),
      };
    }
    const { members, additional } = this.#object(type, declaration);
    return { kind: "object", description, members, additional };
  }

  #object(type: Type, location: Node): ContractObject {
    return {
      kind: "object",
      members: this.#checker
        .getPropertiesOfType(type)
        .filter((property) => property.name !== DROPPED_MEMBER)
        .map((property) => this.#member(property, location)),
      additional: this.#additional(type, location),
    };
  }

  #member(property: TypeSymbol, location: Node): ContractMember {
    const { name } = property;
    const declaration = this.#resolve(property.valueDeclaration);
    const type = this.#checker.getTypeOfSymbolAtLocation(property, location);
    return {
      name,
      description: jsDocOf(declaration),
      optional:
        (property.flags & SymbolFlags.Optional) !== 0 || carriesUndefined(type),
      type: this.#memberType({
        name,
        type,
        location,
        written:
          declaration && isPropertySignatureDeclaration(declaration)
            ? declaration.type
            : undefined,
        filter: filterOf(declaration, name),
        inert: inertOf(declaration, name),
      }),
      examples: examplesOf(declaration, name),
    };
  }

  #callSignatures(type: Type): readonly Signature[] {
    return this.#checker.getSignaturesOfType(type, SignatureKind.Call);
  }

  #memberType({
    name,
    type,
    location,
    written,
    filter,
    inert,
  }: {
    name: string;
    type: Type;
    location: Node;
    written: TypeNode | undefined;
    filter: string | undefined;
    inert: true | undefined;
  }): ContractType {
    const options = isUnion(type) ? this.#unionTypes(type, written) : [type];
    const callable = options.filter(
      (option) => this.#callSignatures(option).length > 0,
    );
    if (callable.length === 0) {
      if (filter) {
        throw new Error(
          `@${FILTER_TAG} on a member that is no contract helper: ${name}`,
        );
      }
      if (inert) {
        throw new Error(
          `@${INERT_TAG} on a member that is no contract helper: ${name}`,
        );
      }
      return this.#walk(type, location, written);
    }
    if (callable.length > 1) {
      throw new Error(
        `A contract helper has multiple callable options in its union: ${this.#text(type)}`,
      );
    }
    const signatures = this.#callSignatures(callable[0]!);
    if (signatures.length > 1) {
      throw new Error(
        `A contract helper has multiple overload signatures: ${this.#text(type)}`,
      );
    }
    const [signature] = signatures;
    const signatureDeclaration = this.#resolve(signature!.declaration);
    const helper: ContractType = {
      kind: "helper",
      name,
      signature: this.#renderSignature(signature!),
      filter,
      inert,
      value: this.#walk(
        this.#checker.getReturnTypeOfSignature(signature!),
        location,
        signatureDeclaration && isSignatureDeclaration(signatureDeclaration)
          ? signatureDeclaration.type
          : undefined,
      ),
    };
    const values = options
      .filter(
        (option) =>
          !hasFlag(option, TypeFlags.Undefined) &&
          this.#callSignatures(option).length === 0,
      )
      .map((option) =>
        this.#walk(option, location, this.#writtenOption(option, written)),
      );
    if (values.length === 0) return helper;
    return { kind: "union", options: [helper, ...sortNullsLast(values)] };
  }

  #walk(type: Type, location: Node, written?: TypeNode): ContractType {
    if (hasFlag(type, TypeFlags.StringLiteral)) {
      return { kind: "literal", value: literalValue(type) as string };
    }
    if (hasFlag(type, TypeFlags.NumberLiteral)) {
      return { kind: "literal", value: literalValue(type) as number };
    }
    if (hasFlag(type, TypeFlags.BooleanLiteral)) {
      return { kind: "literal", value: literalValue(type) as boolean };
    }
    if (hasFlag(type, TypeFlags.String)) {
      return { kind: "primitive", type: "string" };
    }
    if (hasFlag(type, TypeFlags.Number)) {
      return { kind: "primitive", type: "number" };
    }
    if (hasFlag(type, TypeFlags.Boolean)) {
      return { kind: "primitive", type: "boolean" };
    }
    if (hasFlag(type, TypeFlags.Null))
      return { kind: "primitive", type: "null" };
    if (hasFlag(type, TypeFlags.AnyOrUnknown)) return { kind: "unknown" };
    if (this.#checker.isArrayType(type) && type.isTypeReference()) {
      const [element] = this.#checker.getTypeArguments(type);
      return {
        kind: "array",
        items: this.#walk(element!, location, writtenElement(written)),
      };
    }

    const stringified = this.#temporalOf(type);
    if (stringified) return stringified;

    if (this.#callSignatures(type).length > 0) {
      throw new Error(
        `A function is only a contract helper as a direct member: ${this.#text(type)}`,
      );
    }

    const named = this.#nameOf(type);
    if (named) return this.#register(type, named, written);

    if (isUnion(type)) {
      const options = this.#options(type, location, written);
      return options.length === 1 ? options[0]! : { kind: "union", options };
    }
    if (hasFlag(type, TypeFlags.Object | TypeFlags.Intersection)) {
      const values = this.#stringIndexType(type);
      if (values && this.#checker.getPropertiesOfType(type).length === 0) {
        return { kind: "record", values: this.#walk(values, location) };
      }
      return this.#object(type, location);
    }
    throw new Error(`Unsupported contract type: ${this.#text(type)}`);
  }

  #options(type: Type, location: Node, written?: TypeNode): ContractType[] {
    const options = this.#unionTypes(type, written)
      .filter((option) => !hasFlag(option, TypeFlags.Undefined))
      .map((option) =>
        this.#walk(option, location, this.#writtenOption(option, written)),
      );
    return sortNullsLast(options);
  }

  // TypeScript 7 orders the members of a union by a sorted key. Where a type
  // node exists, the contract lists them as the source writes them; see
  // ADR 0015 for the shapes that it follows.
  #unionTypes(type: Type, written: TypeNode | undefined): readonly Type[] {
    const types = unionTypes(type) ?? [];
    const order = written
      ? this.#writtenOrder(written, NO_SUBSTITUTION, new Set())
      : [];
    const rank = (option: Type): number => {
      const index = order.indexOf(typeKey(option));
      return index === -1 ? order.length : index;
    };
    return types.toSorted((a, b) => rank(a) - rank(b));
  }

  /** The member of a written union whose type is this option. */
  #writtenOption(
    option: Type,
    written: TypeNode | undefined,
  ): TypeNode | undefined {
    if (!written) return undefined;
    return unionMembers(written).find(
      (member) => this.#checker.getTypeFromTypeNode(member).id === option.id,
    );
  }

  #writtenOrder(
    node: TypeNode,
    substitution: Substitution,
    expanding: Set<string>,
  ): string[] {
    const order = (child: TypeNode): string[] =>
      this.#writtenOrder(child, substitution, expanding);
    if (isUnionTypeNode(node) || isIntersectionTypeNode(node)) {
      return node.types.flatMap(order);
    }
    if (isParenthesizedTypeNode(node)) return order(node.type);
    if (isConditionalTypeNode(node)) {
      return [...order(node.trueType), ...order(node.falseType)];
    }
    if (isTypeOperatorNode(node) && node.operator === SyntaxKind.KeyOfKeyword) {
      return this.#checker
        .getPropertiesOfType(this.#checker.getTypeFromTypeNode(node.type))
        .flatMap(({ name }) => propertyKeys(name));
    }
    if (isIndexedAccessTypeNode(node)) {
      const object = this.#checker.getTypeFromTypeNode(node.objectType);
      return this.#checker.getPropertiesOfType(object).flatMap((property) => {
        const declaration = this.#resolve(property.valueDeclaration);
        return declaration &&
          isPropertySignatureDeclaration(declaration) &&
          declaration.type
          ? this.#writtenOrder(declaration.type, NO_SUBSTITUTION, expanding)
          : constituentKeys(this.#checker.getTypeOfSymbol(property));
      });
    }
    if (isTypeReferenceNode(node)) {
      const expanded = this.#referenceOrder(node, substitution, expanding);
      if (expanded) return expanded;
    }
    return constituentKeys(this.#checker.getTypeFromTypeNode(node));
  }

  /** Expands a reference to a type parameter or a type alias. */
  #referenceOrder(
    node: TypeNode & { typeName: Node; typeArguments?: readonly TypeNode[] },
    substitution: Substitution,
    expanding: Set<string>,
  ): string[] | undefined {
    let symbol = this.#checker.getSymbolAtLocation(node.typeName);
    if (!symbol) return undefined;
    if ((symbol.flags & SymbolFlags.TypeParameter) !== 0) {
      const argument = substitution.get(symbol.name);
      return argument
        ? this.#writtenOrder(argument.node, argument.substitution, expanding)
        : undefined;
    }
    if ((symbol.flags & SymbolFlags.Alias) !== 0) {
      symbol = this.#checker.getAliasedSymbol(symbol);
    }
    const declaration = this.#resolve(symbol.declarations[0]);
    if (!declaration || !isTypeAliasDeclaration(declaration)) return undefined;
    const key = `${declaration.getSourceFile().fileName}:${declaration.pos}`;
    if (expanding.has(key)) return undefined;
    const parameters = declaration.typeParameters ?? [];
    const inner = new Map(
      parameters.flatMap((parameter, index) => {
        const argument = node.typeArguments?.[index] ?? parameter.defaultType;
        return argument
          ? [[parameter.name.text, { node: argument, substitution }] as const]
          : [];
      }),
    );
    expanding.add(key);
    try {
      return this.#writtenOrder(declaration.type, inner, expanding);
    } finally {
      expanding.delete(key);
    }
  }

  #stringIndexType(type: Type): Type | undefined {
    return this.#checker.getIndexTypeOfType(type, IndexKind.String);
  }

  #additional(
    type: Type,
    location: Node,
  ): ContractAdditionalMembers | undefined {
    const values = this.#stringIndexType(type);
    if (!values) return undefined;
    return {
      description: this.#indexSignatureDoc(type),
      type: this.#walk(values, location),
      schema: this.#extendsInterface(type, TEMPLATE_ITEM_BASE_DATA)
        ? "item-fields"
        : "open",
    };
  }

  #nameOf(type: Type): NamedType | undefined {
    const symbol = type.getAliasSymbol() ?? type.getSymbol();
    const name = symbol?.name;
    if (!name || name.startsWith("__")) return undefined;
    const declaration = this.#resolve(symbol.declarations[0]);
    if (!declaration) return undefined;
    return declaration.getSourceFile().fileName.startsWith(this.#srcDir)
      ? { name, declaration }
      : undefined;
  }

  #interfacesOf(type: Type): InterfaceDeclaration[] {
    return (type.getSymbol()?.declarations ?? [])
      .map((handle) => this.#resolve(handle))
      .filter((declaration) => declaration !== undefined)
      .filter(isInterfaceDeclaration);
  }

  #baseTypes(declaration: InterfaceDeclaration): readonly Type[] {
    const symbol = this.#checker.getSymbolAtLocation(declaration.name);
    if (!symbol) return [];
    const declared = this.#checker.getDeclaredTypeOfSymbol(symbol);
    return declared.isClassOrInterface()
      ? this.#checker.getBaseTypes(declared)
      : [];
  }

  #extendsInterface(type: Type, name: string): boolean {
    for (const declaration of this.#interfacesOf(type)) {
      if (declaration.name.text === name) return true;
      for (const base of this.#baseTypes(declaration)) {
        if (this.#extendsInterface(base, name)) return true;
      }
    }
    return false;
  }

  #indexSignatureDoc(type: Type): string | undefined {
    for (const declaration of this.#interfacesOf(type)) {
      const found = this.#interfaceIndexSignatureDoc(declaration);
      if (found) return found;
    }
    return undefined;
  }

  #interfaceIndexSignatureDoc(
    declaration: InterfaceDeclaration,
  ): string | undefined {
    const own = declaration.members.find(isIndexSignatureDeclaration);
    if (own) return jsDocOf(own);
    for (const base of this.#baseTypes(declaration)) {
      for (const baseDeclaration of this.#interfacesOf(base)) {
        const found = this.#interfaceIndexSignatureDoc(baseDeclaration);
        if (found) return found;
      }
    }
    return undefined;
  }

  #temporalOf(type: Type): ContractStringified | undefined {
    const symbol = type.getSymbol();
    const declaration = this.#resolve(symbol?.declarations[0]);
    if (
      !symbol ||
      !declaration?.getSourceFile().fileName.endsWith(TEMPORAL_LIB)
    ) {
      return undefined;
    }
    return { kind: "stringified", type: `Temporal.${symbol.name}` };
  }

  #renderSignature(signature: Signature): string {
    const declaration = this.#resolve(signature.declaration);
    if (!declaration || !isSignatureDeclaration(declaration)) {
      throw new Error(
        `Unsupported helper signature: ${declaration?.getText() ?? "<none>"}`,
      );
    }
    const parameters = declaration.parameters.map((parameter) => {
      const optional = parameter.questionToken ? "?" : "";
      const type =
        parameter.type?.getText() ??
        this.#text(this.#checker.getTypeAtLocation(parameter));
      return `${parameter.name.getText()}${optional}: ${type}`;
    });
    const returns =
      declaration.type?.getText() ??
      this.#text(this.#checker.getReturnTypeOfSignature(signature));
    return `(${parameters.join(", ")}) => ${returns}`;
  }
}

function hasFlag(type: Type, flag: TypeFlags): boolean {
  return (type.flags & flag) !== 0;
}

function isUnion(type: Type): boolean {
  return hasFlag(type, TypeFlags.Union);
}

function unionTypes(type: Type): readonly Type[] | undefined {
  return type.isUnionType() ? type.getTypes() : undefined;
}

function unionMembers(node: TypeNode): TypeNode[] {
  if (isUnionTypeNode(node)) return node.types.flatMap(unionMembers);
  if (isParenthesizedTypeNode(node)) return unionMembers(node.type);
  return [node];
}

/** The element type node of a written array: `T[]`, `readonly T[]` or `Array<T>`. */
function writtenElement(node: TypeNode | undefined): TypeNode | undefined {
  if (!node) return undefined;
  if (isParenthesizedTypeNode(node)) return writtenElement(node.type);
  if (isArrayTypeNode(node)) return node.elementType;
  if (
    isTypeOperatorNode(node) &&
    node.operator === SyntaxKind.ReadonlyKeyword
  ) {
    return writtenElement(node.type);
  }
  if (
    isTypeReferenceNode(node) &&
    ["Array", "ReadonlyArray"].includes(node.typeName.getText()) &&
    node.typeArguments?.length === 1
  ) {
    return node.typeArguments[0];
  }
  return undefined;
}

function propertyKeys(name: string): string[] {
  const keys = [literalKey(name)];
  if (String(Number(name)) === name) keys.push(literalKey(Number(name)));
  return keys;
}

function constituentKeys(type: Type): string[] {
  return (unionTypes(type) ?? [type]).map(typeKey);
}

function typeKey(type: Type): string {
  return type.isLiteralType() ? literalKey(type.value) : `id:${type.id}`;
}

function literalKey(value: string | number | boolean | bigint): string {
  return `${typeof value}:${String(value)}`;
}

function literalValue(type: Type): string | number | boolean | bigint {
  if (!type.isLiteralType()) {
    throw new Error(`Expected a literal type, found flags ${type.flags}`);
  }
  return type.value;
}

function declaredLiteralOptions(
  declaration: Node,
): ContractLiteral[] | undefined {
  if (!isTypeAliasDeclaration(declaration)) return undefined;
  const union = declaration.type;
  if (!isUnionTypeNode(union)) return undefined;
  const { text } = declaration.getSourceFile();
  const options: ContractLiteral[] = [];
  let cursor = union.getFullStart();
  for (const member of union.types) {
    if (!isLiteralTypeNode(member)) return undefined;
    const { literal } = member;
    let value: string | number;
    if (isStringLiteral(literal)) value = literal.text;
    else if (isNumericLiteral(literal)) value = Number(literal.text);
    else return undefined;
    const description = blockDocIn(text.slice(cursor, member.getStart()));
    cursor = member.getEnd();
    options.push({ kind: "literal", value, description });
  }
  return options;
}

const BLOCK_DOC = regex(`/\\*\\*(?<body>.*?)\\*/`, "gs");

function blockDocIn(slice: string): string | undefined {
  const bodies = [...slice.matchAll(BLOCK_DOC)];
  const body = bodies.at(-1)?.groups?.body;
  if (body === undefined) return undefined;
  return (
    body
      .split("\n")
      .map((line) => line.replace(/^\s*\*? ?/, ""))
      .join("\n")
      .trim() || undefined
  );
}

function isNullOption(option: ContractType): boolean {
  return option.kind === "primitive" && option.type === "null";
}

function sortNullsLast(options: ContractType[]): ContractType[] {
  const nulls = options.filter(isNullOption);
  return [...options.filter((option) => !isNullOption(option)), ...nulls];
}

function carriesUndefined(type: Type): boolean {
  return (
    hasFlag(type, TypeFlags.Undefined) ||
    (unionTypes(type) ?? []).some((o) => hasFlag(o, TypeFlags.Undefined))
  );
}

function docOf(declaration: Node | undefined): JSDoc | undefined {
  return declaration?.jsDoc?.at(-1);
}

function jsDocOf(declaration: Node | undefined): string | undefined {
  return (
    getTextOfJSDocComment(docOf(declaration)?.comment)?.trim() || undefined
  );
}

function tagsOf(declaration: Node | undefined, name: string): JSDocTag[] {
  const tags = docOf(declaration)?.tags ?? [];
  return tags.filter((tag) => tag.tagName.text === name);
}

function tagText(tag: JSDocTag): string {
  return getTextOfJSDocComment(tag.comment)?.trim() ?? "";
}

function singleTagContent(
  declaration: Node | undefined,
  tagName: string,
  member: string,
): string | undefined {
  const tags = tagsOf(declaration, tagName);
  if (tags.length === 0) return undefined;
  if (tags.length > 1) {
    throw new Error(`Member ${member} declares more than one @${tagName}`);
  }
  return tagText(tags[0]!);
}

function filterOf(
  declaration: Node | undefined,
  member: string,
): string | undefined {
  const filter = singleTagContent(declaration, FILTER_TAG, member);
  if (filter === undefined) return undefined;
  if (!FILTER_NAME.test(filter)) {
    throw new Error(
      `@${FILTER_TAG} on ${member} names one snake_case filter and nothing else: ${filter}`,
    );
  }
  return filter;
}

function inertOf(
  declaration: Node | undefined,
  member: string,
): true | undefined {
  const content = singleTagContent(declaration, INERT_TAG, member);
  if (content === undefined) return undefined;
  if (content !== "") {
    throw new Error(
      `@${INERT_TAG} on ${member} must hold no content, found: ${content}`,
    );
  }
  return true;
}

function examplesOf(
  declaration: Node | undefined,
  member: string,
): ContractExample[] | undefined {
  const tags = tagsOf(declaration, "example");
  if (tags.length === 0) return undefined;
  return tags.map((tag) => {
    const text = tagText(tag);
    const groups = EXAMPLE_FENCE.exec(text)?.groups;
    if (!groups || groups.code.includes(FENCE)) {
      throw new Error(
        `@example on ${member} holds no single fenced code block: ${text}`,
      );
    }
    return { lang: groups.lang || undefined, code: groups.code };
  });
}
