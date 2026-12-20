import type { FileSystemTree } from "@webcontainer/api";
import { formatFilename } from "@/features/playground/libs/filename";
import type { TemplateFolder, TemplateItem } from "@/features/playground/libs/path-to-json";

function isFolder(item: TemplateItem): item is TemplateFolder {
  return "folderName" in item;
}

function itemName(item: TemplateItem) {
  if (isFolder(item)) return item.folderName;
  return formatFilename(item.filename, item.fileExtension);
}

function processItem(item: TemplateItem): FileSystemTree[string] {
  if (isFolder(item)) {
    return { directory: transformItems(item.items) };
  }
  return { file: { contents: item.content } };
}

function transformItems(items: TemplateItem[]): FileSystemTree {
  return Object.fromEntries(items.map(item => [itemName(item), processItem(item)]));
}

export function transformToWebContainerFormat(template: TemplateFolder): FileSystemTree {
  return transformItems(template.items);
}
