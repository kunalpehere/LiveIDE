import type { Monaco } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { joinTemplateFilePath, lookupTemplatePath } from "./index";
import type { TemplateFolder } from "./path-to-json";

export function workspaceModelPath(workspace: string, relativePath: string) {
  return `liveide:///${encodeURIComponent(workspace)}/${relativePath.split("/").map(encodeURIComponent).join("/")}`;
}

export function usesReact19(tree: TemplateFolder | null) {
  const manifest = tree && lookupTemplatePath(tree, "package.json").entry;
  if (!manifest || !("content" in manifest)) return false;
  try {
    const json = JSON.parse(manifest.content);
    const version: unknown = json?.dependencies?.react ?? json?.devDependencies?.react;
    return typeof version === "string" && /^[~^]?19(?:\.\d+){0,2}$/.test(version.trim());
  } catch {
    return false;
  }
}

export function workspaceLanguageSources(tree: TemplateFolder): Record<string, string> {
  const sources: Record<string, string> = Object.create(null);
  const visit = (folder: TemplateFolder, path: string) => {
    for (const entry of folder.items) {
      if ("folderName" in entry) {
        if (entry.folderName !== "node_modules") visit(entry, `${path}${entry.folderName}/`);
      } else if (/^(?:[cm]?[tj]s|[tj]sx)$/i.test(entry.fileExtension)) {
        sources[joinTemplateFilePath(path, entry.filename, entry.fileExtension)] = entry.content;
      }
    }
  };
  visit(tree, "");
  return sources;
}

export function registerWorkspaceLibraries(monaco: Monaco, workspace: string, sources: Record<string, string>) {
  const { typescriptDefaults, javascriptDefaults } = monaco.languages.typescript;
  const registrations = Object.entries(sources).flatMap(([path, content]) => {
    // TypeScript resolves literal path segments such as @types and spaces.
    // Monaco's worker accepts either URI spelling for live models, but its
    // extra library lookup compares the key exactly.
    const uri = monaco.Uri.parse(workspaceModelPath(workspace, path)).toString(true);
    return [typescriptDefaults.addExtraLib(content, uri), javascriptDefaults.addExtraLib(content, uri)];
  });
  return () => registrations.forEach(registration => registration.dispose());
}

export function disposeClosedModels(models: Set<editor.ITextModel>, current: editor.ITextModel | null, openModelUris: Set<string>) {
  for (const model of models) {
    if (model === current || openModelUris.has(model.uri.toString())) continue;
    models.delete(model);
    if (!model.isDisposed()) model.dispose();
  }
}
