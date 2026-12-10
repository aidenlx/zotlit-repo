import { Schema } from "effect";
import type {
  Folder,
  Item,
  Node,
  Root,
  Separator,
} from "fumadocs-core/page-tree";
import { Book } from "lucide-react";
import { createElement } from "react";

// The server function serializes the tree, so it carries icon names and not React
// elements. Add a new icon to this map. `lucide-react/dynamic` takes any name, but
// the prerendered HTML then has no icon, and the icon appears late. A label that
// is a React element is dropped: no loader produces one.
const sidebarIcons = { Book };
type SidebarIconName = keyof typeof sidebarIcons;

export const sidebarIconSchema = Schema.Literals(
  Object.keys(sidebarIcons) as SidebarIconName[],
);
const isSidebarIcon = Schema.is(sidebarIconSchema);

type SidebarLabel<T> = Omit<T, "name" | "description" | "icon"> & {
  name: string | undefined;
  description?: string;
  icon?: SidebarIconName;
};

type SidebarPage = SidebarLabel<Item>;
type SidebarFolder = SidebarLabel<Omit<Folder, "children" | "index">> & {
  children: SidebarNode[];
  index?: SidebarPage;
};
type SidebarNode = SidebarPage | SidebarFolder | SidebarLabel<Separator>;
type SidebarTree = Omit<
  Root,
  "name" | "description" | "children" | "fallback"
> & {
  name: string | undefined;
  description?: string;
  children: SidebarNode[];
  fallback?: SidebarTree;
};

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function label({
  name,
  description,
  icon,
}: {
  name?: unknown;
  description?: unknown;
  icon?: unknown;
}) {
  return {
    name: text(name),
    description: text(description),
    icon: isSidebarIcon(icon) ? icon : undefined,
  };
}

function sidebarNodeData(node: Node): SidebarNode {
  if (node.type === "folder") {
    return {
      ...node,
      ...label(node),
      index: node.index && { ...node.index, ...label(node.index) },
      children: node.children.map(sidebarNodeData),
    };
  }
  return { ...node, ...label(node) };
}

export function sidebarTreeData(tree: Root): SidebarTree {
  return {
    ...tree,
    name: text(tree.name),
    description: text(tree.description),
    children: tree.children.map(sidebarNodeData),
    fallback: tree.fallback && sidebarTreeData(tree.fallback),
  };
}

function renderIcon(name: SidebarIconName | undefined) {
  return name && createElement(sidebarIcons[name]);
}

function renderSidebarNode(node: SidebarNode): Node {
  const icon = renderIcon(node.icon);
  if (node.type === "folder") {
    return {
      ...node,
      icon,
      index: node.index && { ...node.index, icon: renderIcon(node.index.icon) },
      children: node.children.map(renderSidebarNode),
    };
  }
  return { ...node, icon };
}

export function renderSidebarTree(tree: SidebarTree): Root {
  return {
    ...tree,
    children: tree.children.map(renderSidebarNode),
    fallback: tree.fallback && renderSidebarTree(tree.fallback),
  };
}
