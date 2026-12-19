import { describe, expect, it } from "vitest";

import {
  findFilePath,
  generateFileId,
  isTemplateFileSelected,
  updateTemplateFileContent,
  joinTemplateFilePath,
} from "@/features/playground/libs";
import type { TemplateFolder } from "@/features/playground/libs/path-to-json";

const appFile = { filename: "App", fileExtension: "tsx", content: "export default App" };
const tree: TemplateFolder = {
  folderName: "Root",
  items: [{ folderName: "src", items: [appFile] }],
};

describe("file tree identity", () => {
  it("finds a nested file path", () => {
    expect(findFilePath(appFile, tree)).toBe("src/App.tsx");
  });

  it("uses the path exactly once in stable editor IDs", () => {
    expect(generateFileId(appFile, tree)).toBe("src/App.tsx");
  });

  it("falls back to a filename when the file is outside the tree", () => {
    expect(generateFileId({ filename: "new", fileExtension: "ts", content: "" }, tree)).toBe("new.ts");
  });

  it("updates only the exact duplicate-basename path", () => {
    const components = { filename: "button", fileExtension: "tsx", content: 'export const source = "COMPONENTS";' };
    const views = { filename: "button", fileExtension: "tsx", content: 'export const source = "VIEWS";' };
    const duplicateTree: TemplateFolder = {
      folderName: "Root",
      items: [
        { folderName: "components", items: [components] },
        { folderName: "views", items: [views] },
      ],
    };

    expect(updateTemplateFileContent(duplicateTree, "components/button.tsx", "COMPONENTS_EDITED")).toBe(true);
    expect(components.content).toBe("COMPONENTS_EDITED");
    expect(views.content).toBe('export const source = "VIEWS";');

    expect(updateTemplateFileContent(duplicateTree, "views/button.tsx", "VIEWS_EDITED")).toBe(true);
    expect(components.content).toBe("COMPONENTS_EDITED");
    expect(views.content).toBe("VIEWS_EDITED");
  });

  it("supports nested exact paths and leaves ordinary unique files working", () => {
    const nested = { filename: "icon", fileExtension: "tsx", content: "OLD_NESTED" };
    const unique = { filename: "main", fileExtension: "ts", content: "OLD_UNIQUE" };
    const nestedTree: TemplateFolder = {
      folderName: "Root",
      items: [
        { folderName: "src", items: [{ folderName: "components", items: [nested] }] },
        unique,
      ],
    };

    expect(updateTemplateFileContent(nestedTree, "src/components/icon.tsx", "NEW_NESTED")).toBe(true);
    expect(updateTemplateFileContent(nestedTree, "main.ts", "NEW_UNIQUE")).toBe(true);
    expect(nested.content).toBe("NEW_NESTED");
    expect(unique.content).toBe("NEW_UNIQUE");
  });

  it("highlights only the duplicate file with the matching full ID", () => {
    const activeComponents = { id: "components/button.tsx", filename: "button", fileExtension: "tsx" };

    expect(isTemplateFileSelected(activeComponents, joinTemplateFilePath("components", "button", "tsx"))).toBe(true);
    expect(isTemplateFileSelected(activeComponents, joinTemplateFilePath("views", "button", "tsx"))).toBe(false);
  });
});
