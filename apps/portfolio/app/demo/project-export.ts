import { strToU8, zipSync, type Zippable } from "fflate";
import { formatFilename } from "@/features/playground/libs/filename";
import type { TemplateFolder } from "@/features/playground/types";
import { isPrivateProjectEntry } from "./project-files";
import { validateProject } from "./project-storage";

export function projectZip(tree: TemplateFolder) {
  validateProject(tree);
  function collect(folder: TemplateFolder): Zippable {
    const entries: Zippable = Object.create(null);
    const portableNames = new Set<string>();
    for (const entry of folder.items) {
      const directory = "folderName" in entry;
      const name = directory ? entry.folderName : formatFilename(entry.filename, entry.fileExtension);
      if (isPrivateProjectEntry(name)) continue;
      const folded = name.toLowerCase();
      if (name === "__proto__" || /[<>:"|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) || portableNames.has(folded)) {
        throw new Error("Rename files with conflicting or non-portable names before exporting.");
      }
      portableNames.add(folded);
      entries[name] = directory ? collect(entry) : strToU8(entry.content);
    }
    return entries;
  }
  return zipSync(collect(tree), { level: 1, mtime: new Date(2020, 0, 1) });
}
