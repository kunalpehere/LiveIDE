export type RuntimeSync = "synced" | "pending" | "unavailable";

export type RuntimeEntry = { path: string; kind: "file" | "directory" };

export type ExplorerRuntimeOperation =
  | { kind: "create-file"; path: string; content: string }
  | { kind: "create-directory"; path: string }
  | { kind: "remove"; path: string; entries: RuntimeEntry[] };

export class RuntimeFilesystemError extends Error {
  constructor(
    readonly code: "invalid-payload" | "payload-too-large" | "conflict" | "filesystem" | "transport",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "RuntimeFilesystemError";
  }
}

export function isWithinPath(path: string, root: string) {
  return path === root || path.startsWith(root + "/");
}

export function assertRuntimePath(path: string) {
  if (typeof path !== "string" || path.includes("\\") || path.includes("\0") || /^[A-Za-z]:/.test(path) ||
    path.split("/").some(part => !part || part === "." || part === "..")) {
    throw new RuntimeFilesystemError("invalid-payload", "Invalid relative runtime path.");
  }
}

// Leave room for the fixed helper and executable in a 32 KiB command line.
// Reject the whole operation before spawning rather than splitting a deletion.
export const MAX_EXPLORER_ARGUMENT_BYTES = 24 * 1024;
const MAX_EXPLORER_JSON_BYTES = (MAX_EXPLORER_ARGUMENT_BYTES / 4) * 3;
const INVALID_PAYLOAD = 64;
const PATH_CONFLICT = 73;
const FILESYSTEM_FAILURE = 74;

export function encodeExplorerOperation(operation: ExplorerRuntimeOperation) {
  const json = JSON.stringify(operation);
  const tooLarge = () => new RuntimeFilesystemError(
    "payload-too-large", "Runtime filesystem request exceeds the argument size limit.",
  );
  if (json.length > MAX_EXPLORER_JSON_BYTES) throw tooLarge();
  const bytes = new TextEncoder().encode(json);
  if (bytes.byteLength > MAX_EXPLORER_JSON_BYTES) throw tooLarge();
  const encoded = btoa(String.fromCharCode(...bytes));
  if (encoded.length > MAX_EXPLORER_ARGUMENT_BYTES) throw tooLarge();
  return encoded;
}

export function checkExplorerExit(exit: number) {
  if (exit === 0) return;
  if (exit === INVALID_PAYLOAD) {
    throw new RuntimeFilesystemError("invalid-payload", "Runtime filesystem helper rejected the operation data.");
  }
  if (exit === PATH_CONFLICT) {
    throw new RuntimeFilesystemError("conflict", "Runtime path is unavailable, has a different type, or contains unrelated entries.");
  }
  if (exit === FILESYSTEM_FAILURE) {
    throw new RuntimeFilesystemError("filesystem", "Runtime filesystem operation failed.");
  }
  throw new RuntimeFilesystemError("transport", `Runtime filesystem helper exited unexpectedly (code ${exit}).`);
}

// The SDK lacks lstat, exclusive creation and non-recursive rmdir. Keep the
// executable fixed and pass operation data separately, without using the PTY.
// The browser Node launcher alters escape sequences in raw -e source.
export const explorerFilesystemScript = String.raw`
const fs = require("fs");
function validPath(path) {
  return typeof path === "string" && !path.includes(String.fromCharCode(92)) && !path.includes(String.fromCharCode(0)) &&
    !/^[A-Za-z]:/.test(path) && path.split("/").every(part => part && part !== "." && part !== "..");
}
function decode() {
  const encoded = process.argv[1];
  if (process.argv.length !== 2 || !encoded || encoded.length > ${MAX_EXPLORER_ARGUMENT_BYTES} ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error("Invalid operation argument");
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) throw new Error("Invalid base64");
  const operation = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!operation || !validPath(operation.path)) throw new Error("Invalid operation path");
  const { kind, path, content, entries } = operation;
  if (kind === "create-directory" || (kind === "create-file" && typeof content === "string")) return operation;
  if (kind !== "remove" || !Array.isArray(entries) || entries.at(-1)?.path !== path) {
    throw new Error("Invalid operation");
  }
  const directories = new Map();
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index];
    if (!entry || !validPath(entry.path) || (entry.path !== path && !entry.path.startsWith(path + "/")) ||
        (entry.kind !== "file" && entry.kind !== "directory") || directories.has(entry.path) ||
        (entry.path !== path && !directories.get(entry.path.slice(0, entry.path.lastIndexOf("/"))))) {
      throw new Error("Invalid removal entry");
    }
    directories.set(entry.path, entry.kind === "directory");
  }
  return operation;
}
function conflict() {
  return Object.assign(new Error("Runtime path conflict"), { code: "RUNTIME_PATH_CONFLICT" });
}
function failureCode(error) {
  return ["RUNTIME_PATH_CONFLICT", "EEXIST", "ENOENT", "ENOTDIR", "EISDIR", "ENOTEMPTY"].includes(error.code)
    ? ${PATH_CONFLICT} : ${FILESYSTEM_FAILURE};
}
function stat(path) {
  try { return fs.lstatSync(path); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}
function parentsExist(path) {
  const parts = path.split("/");
  parts.pop();
  let parent = ".";
  for (const part of parts) {
    parent += "/" + part;
    const entry = stat(parent);
    if (!entry) return false;
    if (!entry.isDirectory()) throw conflict();
  }
  return true;
}
function apply(operation) {
  const path = "./" + operation.path;
  if (operation.kind === "create-file") {
    if (!parentsExist(operation.path)) throw conflict();
    fs.writeFileSync(path, operation.content, { flag: "wx" });
  } else if (operation.kind === "create-directory") {
    if (!parentsExist(operation.path)) throw conflict();
    fs.mkdirSync(path);
  } else {
    let exit = 0;
    for (const entry of operation.entries) {
      try {
        if (!parentsExist(entry.path)) continue;
        const target = "./" + entry.path;
        const current = stat(target);
        if (!current) continue;
        if (entry.kind === "directory" && current.isDirectory()) fs.rmdirSync(target);
        else if (entry.kind === "file" && current.isFile()) fs.unlinkSync(target);
        else throw conflict();
      } catch (error) {
        if (error.code !== "ENOENT") exit = Math.max(exit, failureCode(error));
      }
    }
    return exit;
  }
  return 0;
}
let operation;
try { operation = decode(); }
catch { process.exitCode = ${INVALID_PAYLOAD}; }
if (operation) {
  try { process.exitCode = apply(operation); }
  catch (error) { process.exitCode = failureCode(error); }
}
`;
