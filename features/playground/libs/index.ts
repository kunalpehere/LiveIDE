import type { TemplateFile, TemplateFolder, TemplateItem } from "./path-to-json";
import { formatFilename } from "./filename";

export function findFilePath(
  file: Pick<TemplateFile, "filename" | "fileExtension"> & { id?: string },
  folder: TemplateFolder,
  pathSoFar: string[] = []
): string | null {
  const walk = (current: TemplateFolder, parents: string[], matches: (item: TemplateFile, path: string) => boolean): string | null => {
    for (const item of current.items) {
      if ("folderName" in item) {
        const found = walk(item, [...parents, item.folderName], matches);
        if (found) return found;
      } else {
        const path = [...parents, formatFilename(item.filename, item.fileExtension)].join("/");
        if (matches(item, path)) return path;
      }
    }
    return null;
  };
  // Tree selections retain object identity; open drafts retain their path ID.
  // Resolve either before the name fallback to distinguish duplicate basenames.
  return walk(folder, pathSoFar, item => item === file)
    || (file.id ? walk(folder, pathSoFar, (item, path) => path === file.id && item.filename === file.filename && item.fileExtension === file.fileExtension) : null)
    || walk(folder, pathSoFar, item => item.filename === file.filename && item.fileExtension === file.fileExtension);
}


export async function longPoll<T>(
  url: string,
  options: RequestInit,
  checkCondition: (response: T) => boolean,
  interval: number = 1000, // Poll every 1 second
  timeout: number = 10000 // Timeout after 10 seconds
): Promise<T> {
  const startTime = Date.now();

  while (true) {
    try {
      const response = await fetch(url, options);
      if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
      }

      const data: T = await response.json();

      // Check if the condition is met
      if (checkCondition(data)) {
        return data;
      }

      // Check if the timeout has been reached
      if (Date.now() - startTime >= timeout) {
        throw new Error("Long polling timed out");
      }

      // Wait for the specified interval before the next poll
      await new Promise((resolve) => setTimeout(resolve, interval));
    } catch (error) {
      console.error("Error during long polling:", error);
      throw error;
    }
  }
}

  // Helper function to generate unique file ID
/**
 * Generates a unique file ID based on file location in folder structure
 * @param file The template file
 * @param rootFolder The root template folder containing all files
 * @returns A unique file identifier including full path
 */
export const generateFileId = (file: TemplateFile, rootFolder: TemplateFolder): string => {
  // Find the file's path in the folder structure
  const path = findFilePath(file, rootFolder)?.replace(/^\/+/, '') || '';
  
  // Handle empty/undefined file extension
  if (path) return path;
  return formatFilename(file.filename, file.fileExtension?.trim());
}

export function normalizeRelativePath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+/g, "/");
}

/** An exact lookup also reports a file that replaced an ancestor directory. */
export function lookupTemplatePath(root: TemplateFolder, path: string) {
  let folder = root;
  const segments = path.split("/");
  for (const [index, name] of segments.entries()) {
    const entry: TemplateItem | undefined = folder.items.find(item =>
      ("folderName" in item ? item.folderName : formatFilename(item.filename, item.fileExtension)) === name);
    if (!entry || index === segments.length - 1) return { entry, blocked: false };
    if (!("folderName" in entry)) return { entry: undefined, blocked: true };
    folder = entry;
  }
  return { entry: undefined, blocked: false };
}

export function joinTemplateFilePath(
  parentPath: string,
  filename: string,
  fileExtension: string,
): string {
  const name = formatFilename(filename, fileExtension);
  return normalizeRelativePath(parentPath ? `${parentPath}/${name}` : name);
}

export function updateTemplateFileContent(
  folder: TemplateFolder,
  filePath: string,
  content: string,
): boolean {
  const targetPath = normalizeRelativePath(filePath);

  const walk = (current: TemplateFolder, parents: string[]): boolean => {
    for (const item of current.items) {
      if ("folderName" in item) {
        if (walk(item, [...parents, item.folderName])) return true;
        continue;
      }

      const candidatePath = joinTemplateFilePath(
        parents.join("/"),
        item.filename,
        item.fileExtension,
      );
      if (candidatePath === targetPath) {
        item.content = content;
        return true;
      }
    }
    return false;
  };

  return walk(folder, []);
}

export function isTemplateFileSelected(
  selectedFile: ({ id?: string } & Pick<TemplateFile, "filename" | "fileExtension">) | null | undefined,
  candidatePath: string,
): boolean {
  if (!selectedFile) return false;
  if (selectedFile.id) {
    return normalizeRelativePath(selectedFile.id) === normalizeRelativePath(candidatePath);
  }
  const candidateName = formatFilename(selectedFile.filename, selectedFile.fileExtension);
  return candidateName === candidatePath.split("/").pop();
}
