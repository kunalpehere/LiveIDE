import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const source = new URL("../../../starter-templates/react-ts/", import.meta.url);
const destination = new URL("../generated/", import.meta.url);
// Publish only the reviewed React starter files, and keep its dependency lock.
const paths = [
  "index.html",
  "package.json",
  "package-lock.json",
  "postcss.config.mjs",
  "vite.config.mjs",
  "src/App.css",
  "src/App.tsx",
  "src/index.css",
  "src/index.tsx",
];
const root = { folderName: "react-ts", items: [] };
for (const path of paths) {
  const segments = path.split("/");
  const basename = segments.pop();
  let folder = root;
  for (const folderName of segments) {
    let entry = folder.items.find(item => item.folderName === folderName);
    if (!entry) {
      entry = { folderName, items: [] };
      folder.items.push(entry);
    }
    folder = entry;
  }
  const dot = basename.lastIndexOf(".");
  folder.items.push({
    filename: basename.slice(0, dot),
    fileExtension: basename.slice(dot + 1),
    content: await readFile(new URL(path, source), "utf8"),
  });
}
await mkdir(destination, { recursive: true });
await writeFile(new URL("react-ts.json", destination), JSON.stringify(root));
await copyFile(new URL("../../../node_modules/fflate/LICENSE", import.meta.url),
  new URL("../public/monaco/notices/fflate-MIT.txt", import.meta.url));
