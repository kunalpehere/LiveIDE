import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const monacoRoot = path.dirname(require.resolve("monaco-editor/package.json"));
const source = path.join(monacoRoot, "min", "vs");
const publicRoot = path.resolve("public", "monaco");
const destination = path.join(publicRoot, "vs");
mkdirSync(destination, { recursive: true });
cpSync(source, destination, { recursive: true });

const notices = path.join(publicRoot, "notices");
mkdirSync(notices, { recursive: true });
copyFileSync(path.join(monacoRoot, "LICENSE"), path.join(notices, "monaco-editor-LICENSE.txt"));
copyFileSync(path.join(monacoRoot, "ThirdPartyNotices.txt"), path.join(notices, "monaco-editor-ThirdPartyNotices.txt"));
const lucideRoot = path.dirname(require.resolve("lucide-react/package.json"));
copyFileSync(path.join(lucideRoot, "LICENSE"), path.join(notices, "lucide-react-LICENSE.txt"));
copyFileSync(new URL("../docs/licenses/shadcn-ui-MIT.txt", import.meta.url), path.join(notices, "shadcn-ui-MIT.txt"));

// Ship the installed React 19 declaration entry points and their dependencies.
// The worker serves these from its own virtual filesystem.
const packages = {
  "@types/react": ["index.d.ts", "global.d.ts", "jsx-runtime.d.ts", "jsx-dev-runtime.d.ts"],
  csstype: ["index.d.ts"],
};
const declarations = {};
for (const [packageName, files] of Object.entries(packages)) {
  const packageRoot = path.dirname(require.resolve(`${packageName}/package.json`));
  const noticeName = `${packageName.replace(/^@/, "").replace("/", "-")}-LICENSE.txt`;
  copyFileSync(path.join(packageRoot, "LICENSE"), path.join(notices, noticeName));
  for (const file of files) {
    declarations[`node_modules/${packageName}/${file}`] = readFileSync(path.join(packageRoot, file), "utf8");
  }
}
writeFileSync(path.join(publicRoot, "react-19-types.json"), JSON.stringify(declarations));
console.log("Prepared local Monaco scripts and workers");
