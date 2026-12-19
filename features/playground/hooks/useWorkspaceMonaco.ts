"use client";

import { useEffect } from "react";
import type { Monaco } from "@monaco-editor/react";
import type { TemplateFolder } from "../libs/path-to-json";
import { registerWorkspaceLibraries, usesReact19, workspaceLanguageSources } from "../libs/workspace-monaco";

export function useWorkspaceMonaco(monaco: Monaco | null, workspace: string, tree: TemplateFolder | null) {
  const react19 = usesReact19(tree);

  useEffect(() => {
    if (!monaco) return;
    const ts = monaco.languages.typescript;
    const defaults = [ts.typescriptDefaults, ts.javascriptDefaults];
    for (const language of defaults) {
      language.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false });
      language.setCompilerOptions({
        target: ts.ScriptTarget.Latest,
        moduleResolution: ts.ModuleResolutionKind.NodeJs,
        module: react19 ? ts.ModuleKind.ESNext : ts.ModuleKind.CommonJS,
        jsx: react19 ? ts.JsxEmit.ReactJSX : ts.JsxEmit.React,
        allowJs: true,
        allowNonTsExtensions: true,
        noEmit: true,
        esModuleInterop: true,
      });
      language.setEagerModelSync(true);
    }
  }, [monaco, react19]);

  useEffect(() => {
    if (!monaco || !tree) return;
    return registerWorkspaceLibraries(monaco, workspace, workspaceLanguageSources(tree));
  }, [monaco, workspace, tree]);

  useEffect(() => {
    if (!monaco || !react19) return;
    const controller = new AbortController();
    let unregister: (() => void) | undefined;

    async function loadDeclarations(instance: Monaco) {
      const response = await fetch("/monaco/react-19-types.json", { signal: controller.signal });
      if (!response.ok) throw new Error(`React declaration request returned HTTP ${response.status}`);
      const sources: Record<string, string> = await response.json();
      if (!controller.signal.aborted) unregister = registerWorkspaceLibraries(instance, workspace, sources);
    }

    void loadDeclarations(monaco).catch(error => {
      if (controller.signal.aborted && error instanceof DOMException && error.name === "AbortError") return;
      console.error("Monaco could not load React declarations", error);
    });

    return () => {
      controller.abort();
      unregister?.();
    };
  }, [monaco, workspace, react19]);
}
