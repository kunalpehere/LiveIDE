import type { Monaco } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { describe, expect, it, vi } from "vitest";
import { disposeClosedModels, registerWorkspaceLibraries, usesReact19, workspaceLanguageSources, workspaceModelPath } from "@/features/playground/libs/workspace-monaco";

const file = (filename: string, fileExtension: string, content: string) => ({ filename, fileExtension, content });

describe("workspace Monaco resources", () => {
  it("registers the React preset only for compatible explicit React dependencies", () => {
    const manifest = (react: string) => ({ folderName: "root", items: [file("package", "json", JSON.stringify({ dependencies: { react } }))] });
    expect(usesReact19(manifest("^19.0.0"))).toBe(true);
    expect(usesReact19(manifest("~19.2"))).toBe(true);
    expect(usesReact19(manifest("^18.3.1"))).toBe(false);
    expect(usesReact19(manifest("https://example.com/react-19.tgz"))).toBe(false);
    expect(usesReact19({ folderName: "root", items: [file("package", "json", "{")] })).toBe(false);
  });

  it("registers exact nested paths for both workers, then disposes only those registrations", () => {
    const sources = workspaceLanguageSources({ folderName: "root", items: [
      { folderName: "a", items: [file("index", "tsx", "export const a = 1;")] },
      { folderName: "b", items: [file("index", "tsx", "export const b = 2;")] },
      { folderName: "node_modules", items: [file("index", "ts", "ignored")] },
      file(".gitignore", "", "ignored"), file("Dockerfile", "", "ignored"),
    ] });
    expect(sources).toEqual({ "a/index.tsx": "export const a = 1;", "b/index.tsx": "export const b = 2;" });
    const dispose = vi.fn();
    const typescript = { addExtraLib: vi.fn(() => ({ dispose })) };
    const javascript = { addExtraLib: vi.fn(() => ({ dispose })) };
    const monaco = {
      Uri: { parse: (path: string) => ({ toString: (skipEncoding: boolean) => skipEncoding ? decodeURIComponent(path) : path }) },
      languages: { typescript: { typescriptDefaults: typescript, javascriptDefaults: javascript } },
    } as unknown as Monaco;
    const unregister = registerWorkspaceLibraries(monaco, "workspace-1", sources);
    expect(typescript.addExtraLib).toHaveBeenCalledWith(sources["a/index.tsx"], "liveide:///workspace-1/a/index.tsx");
    expect(javascript.addExtraLib).toHaveBeenCalledWith(sources["b/index.tsx"], "liveide:///workspace-1/b/index.tsx");
    expect(workspaceModelPath("workspace-2", "a/index.tsx")).not.toBe(workspaceModelPath("workspace-1", "a/index.tsx"));
    unregister();
    expect(dispose).toHaveBeenCalledTimes(4);

    const unregisterReact = registerWorkspaceLibraries(monaco, "workspace-1", {
      "node_modules/@types/react/index.d.ts": "export {};",
    });
    expect(typescript.addExtraLib).toHaveBeenLastCalledWith("export {};", "liveide:///workspace-1/node_modules/@types/react/index.d.ts");
    unregisterReact();
  });

  it("retains open models and defers disposal of a closing model until it detaches", () => {
    const model = (path: string) => ({ uri: new URL(workspaceModelPath("w", path)), isDisposed: vi.fn(() => false), dispose: vi.fn() });
    const old = model("src/App.tsx");
    const current = model("moved/App.tsx");
    const inactive = model("Dockerfile");
    const models = new Set([old, current, inactive]) as unknown as Set<editor.ITextModel>;
    const open = new Set([current.uri.toString(), inactive.uri.toString()]);
    disposeClosedModels(models, old as unknown as editor.ITextModel, open);
    expect(old.dispose).not.toHaveBeenCalled();
    disposeClosedModels(models, current as unknown as editor.ITextModel, open);
    disposeClosedModels(models, current as unknown as editor.ITextModel, open);
    expect(old.dispose).toHaveBeenCalledOnce();
    expect(current.dispose).not.toHaveBeenCalled();
    expect(inactive.dispose).not.toHaveBeenCalled();
  });
});
