import { lookupTemplatePath } from "@/features/playground/libs";
import { formatFilename, validateFilename } from "@/features/playground/libs/filename";
import type { TemplateFolder } from "@/features/playground/types";
import { RESOURCE_LIMITS, utf8Bytes, validateProjectResources } from "@/lib/resource-limits";
import { isPrivateProjectEntry } from "./project-files";

const databaseName = "liveide-portfolio";
const storeName = "projects";
const projectKey = "react-ts";
const draftKey = "liveide-portfolio:react-ts:draft:v1";

export type ProjectView = { openPaths: string[]; activePath: string | null };
type Snapshot = { version: 1; tree: TemplateFolder | null; revision: string; view: ProjectView };
export type Draft = {
  version: 1;
  tree: TemplateFolder;
  revision: string | null;
  structureChanged: boolean;
  edits: { path: string; content: string }[];
  view: ProjectView;
};

export class InvalidProjectRecord extends Error {}
export class StaleProjectRecord extends Error {}

export function validateProject(value: unknown): asserts value is TemplateFolder {
  validateProjectResources(value);
  const root = value as TemplateFolder;
  if (!Array.isArray(root.items) || validateFilename(root.folderName, "")) throw new InvalidProjectRecord();
  const walk = (folder: TemplateFolder) => {
    const names = new Set<string>();
    for (const entry of folder.items) {
      const directory = "folderName" in entry;
      const name = directory ? entry.folderName : formatFilename(entry.filename, entry.fileExtension);
      if (names.has(name) || validateFilename(directory ? entry.folderName : entry.filename, directory ? "" : entry.fileExtension)) {
        throw new InvalidProjectRecord("Use valid, unique names within each folder.");
      }
      names.add(name);
      if (directory) walk(entry);
    }
  };
  walk(root);
}

function validateStorableProject(tree: TemplateFolder) {
  validateProject(tree);
  const visit = (folder: TemplateFolder) => {
    for (const entry of folder.items) {
      const directory = "folderName" in entry;
      const name = directory ? entry.folderName : formatFilename(entry.filename, entry.fileExtension);
      if (isPrivateProjectEntry(name)) throw new Error("Remove credential files or generated folders before saving.");
      if (directory) visit(entry);
    }
  };
  visit(tree);
}

function validView(view?: ProjectView) {
  return view && Array.isArray(view.openPaths) && view.openPaths.length <= RESOURCE_LIMITS.files &&
    view.openPaths.every(path => typeof path === "string" && path.length <= 5400) &&
    (view.activePath === null || (typeof view.activePath === "string" && view.activePath.length <= 5400));
}

function readRecord(value: unknown): Snapshot | null {
  if (value === undefined) return null;
  try {
    const state = value as Snapshot;
    if (state?.version !== 1 || typeof state.revision !== "string" || !validView(state.view)) throw new InvalidProjectRecord();
    if (state.tree !== null) validateStorableProject(state.tree);
    return state;
  } catch {
    throw new InvalidProjectRecord("The saved project is unreadable or uses an unsupported format.");
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Another tab is blocking browser storage."));
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
}

async function transact(mode: IDBTransactionMode, apply: (stored: Snapshot | null, store: IDBObjectStore) => Snapshot | null) {
  const db = await openDatabase();
  try {
    return await new Promise<Snapshot | null>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const read = store.get(projectKey);
      let result: Snapshot | null = null;
      let problem: unknown;
      read.onsuccess = () => {
        try { result = apply(readRecord(read.result), store); }
        catch (error) { problem = error; tx.abort(); }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(problem ?? tx.error ?? new Error("Browser storage transaction aborted."));
    });
  } finally {
    db.close();
  }
}

export function loadProject() {
  return transact("readonly", stored => stored);
}

export async function commitProject(expectedRevision: string | null, tree: TemplateFolder | null, view: ProjectView) {
  if (tree) validateStorableProject(tree);
  const revision = crypto.randomUUID();
  await transact("readwrite", (stored, store) => {
    if ((stored?.revision ?? null) !== expectedRevision) throw new StaleProjectRecord();
    // A reset removes the saved tree and leaves a fresh revision so stale tabs
    // cannot overwrite the reset from an earlier revision of the workspace.
    const next: Snapshot = { version: 1, tree, revision, view };
    store.put(next, projectKey);
    return next;
  });
  return revision;
}

export function loadDraft(): Draft | null {
  const raw = sessionStorage.getItem(draftKey);
  if (raw === null) return null;
  const draft = JSON.parse(raw) as Draft;
  if (draft?.version !== 1 || (draft.revision !== null && typeof draft.revision !== "string") ||
    typeof draft.structureChanged !== "boolean" || !validView(draft.view) ||
    !Array.isArray(draft.edits) || draft.edits.length > RESOURCE_LIMITS.files) throw new InvalidProjectRecord();
  validateStorableProject(draft.tree);
  const seen = new Set<string>();
  for (const edit of draft.edits) {
    if (!edit || typeof edit.path !== "string" || typeof edit.content !== "string" ||
      seen.has(edit.path) || utf8Bytes(edit.content) > RESOURCE_LIMITS.fileBytes) throw new InvalidProjectRecord();
    const { entry } = lookupTemplatePath(draft.tree, edit.path);
    if (!entry || !("filename" in entry)) throw new InvalidProjectRecord();
    seen.add(edit.path);
  }
  return draft;
}

export function writeDraft(draft: Draft | null) {
  if (!draft) {
    sessionStorage.removeItem(draftKey);
    return;
  }
  validateStorableProject(draft.tree);
  const serialized = JSON.stringify(draft);
  if (draft.edits.some(edit => utf8Bytes(edit.content) > RESOURCE_LIMITS.fileBytes) ||
    utf8Bytes(serialized) > RESOURCE_LIMITS.projectJsonBytes) throw new Error("Draft recovery limit exceeded.");
  sessionStorage.setItem(draftKey, serialized);
}
