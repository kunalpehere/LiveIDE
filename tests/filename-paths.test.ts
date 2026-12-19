import { describe, expect, it } from "vitest";
import { parseFilename, formatFilename } from "@/features/playground/libs/filename";
import { getEditorLanguage } from "@/features/playground/libs/editor-config";
import { findFilePath, isTemplateFileSelected } from "@/features/playground/libs";
import { transformToWebContainerFormat } from "@/features/webcontainers/hooks/transformer";

describe("filename input", () => {
  it.each([
    ["Dockerfile", "", "Dockerfile", ""],
    ["Makefile", "", "Makefile", ""],
    ["LICENSE", "", "LICENSE", ""],
    [".gitignore", "", ".gitignore", ""],
    [".env.example", "", ".env", "example"],
    ["README.md", "", "README", "md"],
    ["app.tsx", "", "app", "tsx"],
    ["config", "json", "config", "json"],
    ["config.JSON", "json", "config", "JSON"],
  ])("resolves %s with optional extension %s", (input, optional, filename, fileExtension) => {
    expect(parseFilename(input, optional)).toEqual({ filename, fileExtension });
    expect(formatFilename(filename, fileExtension)).toBe(input === "config" ? "config.json" : input);
  });

  it.each([
    ["README.md", "js", /different extension/],
    [".gitignore", "js", /hidden filename/],
    ["", "", /filename/],
    ["Dockerfile.", "", /end with a dot/],
    ["Dockerfile.", "txt", /end with a dot/],
    ["config/Dockerfile", "", /path separators/],
    ["config", ".json", /valid extension/],
  ])("rejects %j with extension %j", (input, optional, error) => {
    expect(parseFilename(input, optional)).toEqual({ error: expect.stringMatching(error) });
  });
});

it("uses exact names for the editor and runtime tree without changing legacy pairs", () => {
  const dockerfile = { filename: "Dockerfile", fileExtension: "", content: "FROM scratch" };
  const dotfile = { filename: ".gitignore", fileExtension: "", content: "node_modules" };
  const legacy = { filename: "README.md", fileExtension: "js", content: "" };
  const tree = {
    folderName: "Root",
    items: [legacy, { folderName: "config", items: [dockerfile, dotfile] }],
  };

  expect(findFilePath(dockerfile, tree)).toBe("config/Dockerfile");
  expect(isTemplateFileSelected(dotfile, "config/.gitignore")).toBe(true);
  expect(getEditorLanguage(dockerfile.fileExtension)).toBe("plaintext");
  expect(getEditorLanguage("md")).toBe("markdown");
  expect(transformToWebContainerFormat(tree)).toEqual({
    "README.md.js": { file: { contents: "" } },
    config: { directory: {
      Dockerfile: { file: { contents: "FROM scratch" } },
      ".gitignore": { file: { contents: "node_modules" } },
    } },
  });
});
