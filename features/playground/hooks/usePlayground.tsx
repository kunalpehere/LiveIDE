
import { useState, useEffect, useCallback, useLayoutEffect, useRef } from 'react';
import { toast } from 'sonner';
import { getPlaygroundById, SaveUpdatedCode } from '@/features/playground/actions';
import type { TemplateFolder } from '@/features/playground/libs/path-to-json';
import { validateProjectResources } from '@/lib/resource-limits';
import { lookupTemplatePath } from '../libs';
import { assertRuntimePath } from '@/features/webcontainers/service/runtime-filesystem';
import { type SaveTemplate, WorkspaceSaveCancelled } from './workspace-mutation';
import { readWorkspaceGrant, useWorkspacePermission } from './useWorkspacePermission';

interface PlaygroundData {
  id: string;
  title: string;
  description: string | null;
  template: string;
  githubImported?: boolean;
  accessRole: "OWNER" | "EDITOR" | "VIEWER";
}

interface UsePlaygroundReturn {
  playgroundData: PlaygroundData | null;
  templateData: TemplateFolder | null;
  isLoading: boolean;
  error: "access-unavailable" | "temporary" | null;
  loadPlayground: () => Promise<void>;
  saveTemplateData: SaveTemplate;
  permission: ReturnType<typeof useWorkspacePermission>;
}

type WorkspaceSession = { id: string; version?: number; load: number; loading: boolean; saving: boolean };

export const usePlayground = (id: string): UsePlaygroundReturn => {
  const [playgroundData, setPlaygroundData] = useState<PlaygroundData | null>(null);
  const [templateData, setTemplateData] = useState<TemplateFolder | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<UsePlaygroundReturn["error"]>(null);
  const session = useRef<WorkspaceSession | null>(null);
  const permission = useWorkspacePermission(id, !isLoading && !error && playgroundData?.id === id ? playgroundData.accessRole : undefined);
  const { canSubmit, isCurrent: isPermissionCurrent, onAuthorizationRejected, epoch } = permission;
  useLayoutEffect(() => {
    const current: WorkspaceSession = { id, load: 0, loading: true, saving: false };
    session.current = current;
    return () => { session.current = null; };
  }, [id]);

  const loadPlayground = useCallback(async () => {
    const current = session.current;
    if (!id || current?.id !== id || current.saving) return;
    const load = ++current.load;
    current.loading = true;
    const isCurrent = () => session.current === current && current.load === load;

    try {
      setIsLoading(true);
      setError(null);

      const data = await getPlaygroundById(id);
      if (!isCurrent()) return;
      setPlaygroundData(data);

      const rawContent = data?.templateFiles?.[0]?.content;
      current.version = data?.templateFiles?.[0]?.version;
      if (typeof rawContent === "string") {
        const parsedContent = JSON.parse(rawContent);
        setTemplateData(parsedContent);
        return;
      }
      if (rawContent && typeof rawContent === "object" && !Array.isArray(rawContent) && "folderName" in rawContent && "items" in rawContent && Array.isArray(rawContent.items)) {
        setTemplateData(rawContent as unknown as TemplateFolder);
        return;
      }

      // Load template from API if not in saved content
      const res = await fetch(`/api/template/${id}`);
      if (!res.ok) throw new Error(`Failed to load template: ${res.status}`);

      const templateRes = await res.json();
      if (!isCurrent()) return;
      if (templateRes.templateJson && Array.isArray(templateRes.templateJson)) {
        setTemplateData({
          folderName: "Root",
          items: templateRes.templateJson,
        });
      } else {
        setTemplateData(templateRes.templateJson || {
          folderName: "Root",
          items: [],
        });
      }

    } catch {
      if (!isCurrent()) return;
      const grant = await readWorkspaceGrant(id, AbortSignal.timeout(8_000)).catch(() => undefined);
      if (isCurrent()) setError(grant === "unavailable" ? "access-unavailable" : "temporary");
    } finally {
      if (isCurrent()) {
        current.loading = false;
        setIsLoading(false);
      }
    }
  }, [id]);

  const saveTemplateData: SaveTemplate = useCallback(async (data, deletion) => {
    const current = session.current;
    const mayWrite = () => canSubmit() && isPermissionCurrent(epoch);
    if (current?.id !== id || current.loading || playgroundData?.id !== id || !mayWrite()) throw new WorkspaceSaveCancelled();
    if (current.saving) throw new Error("Another workspace change is still in progress.");
    current.saving = true;
    const expectedVersion = current.version;
    try {
      validateProjectResources(data);
      if (deletion) assertRuntimePath(deletion.path);
      const saved = await SaveUpdatedCode(id, data, expectedVersion);
      if (session.current !== current) throw new WorkspaceSaveCancelled();
      if (!saved.success) {
        if (saved.code === "FORBIDDEN" || saved.code === "UNAUTHENTICATED") onAuthorizationRejected();
        if (saved.code === "SAVE_CONFLICT" && deletion) {
          try {
            const latest = await getPlaygroundById(id);
            if (session.current !== current || !mayWrite()) throw new WorkspaceSaveCancelled();
            const record = latest?.templateFiles?.[0];
            if (latest?.id !== id || !["OWNER", "EDITOR"].includes(latest.accessRole) ||
                !record || expectedVersion === undefined || !Number.isSafeInteger(record.version) ||
                record.version <= expectedVersion) {
              return { status: "unresolved" };
            }
            const tree = validateProjectResources(record.content).root as TemplateFolder;
            if (!("folderName" in tree)) return { status: "unresolved" };
            const target = lookupTemplatePath(tree, deletion.path);
            current.version = record.version;
            setTemplateData(tree);
            return { status: target.entry || target.blocked ? "conflict" : "already-absent", tree };
          } catch (error) {
            if (error instanceof WorkspaceSaveCancelled) throw error;
            return { status: "unresolved" };
          }
        }
        throw new Error(`${saved.code}: ${saved.message}`);
      }
      // Conditional save readback can observe a later writer. Keep the revision
      // that matches our submitted tree so the next write still checks it.
      current.version = expectedVersion === undefined
        ? saved.data.version
        : Math.min(saved.data.version, expectedVersion + 1);
      setTemplateData(data);
    } catch (error) {
      if (session.current !== current) throw new WorkspaceSaveCancelled();
      console.error("Error saving template data:", error);
      if (error instanceof Error && error.message.includes("SAVE_CONFLICT")) {
        toast.error("This playground changed in another session. Reload before saving again.");
      } else {
        toast.error(error instanceof Error ? error.message : "Failed to save changes. Please retry.");
      }
      throw error;
    } finally {
      current.saving = false;
    }
  }, [id, playgroundData?.id, canSubmit, onAuthorizationRejected, isPermissionCurrent, epoch]);

  useEffect(() => {
    loadPlayground();
  }, [loadPlayground]);

  return {
    playgroundData,
    templateData,
    isLoading,
    error,
    loadPlayground,
    saveTemplateData,
    permission,
  };
};
