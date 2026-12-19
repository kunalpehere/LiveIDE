import type { TemplateFolder } from "../types";

export type DeletionReconciliation =
  | { status: "already-absent" | "conflict"; tree: TemplateFolder }
  | { status: "unresolved" };

export type SaveTemplate = (
  tree: TemplateFolder,
  deletion?: { path: string },
) => Promise<void | DeletionReconciliation>;

export class WorkspaceSaveCancelled extends Error {}
