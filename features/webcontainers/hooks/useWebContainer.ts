import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";

import type { TemplateFolder } from "@/features/playground/libs/path-to-json";
import { transformToWebContainerFormat } from "./transformer";
import webContainerService from "../service/webContainerService";
import { TerminalSessions } from "../service/terminal-sessions";
import type { ExplorerRuntimeOperation } from "../service/runtime-filesystem";

interface UseWebContainerProps {
  projectId: string;
  templateData: TemplateFolder | null;
  canEdit?: boolean;
  autoStart?: boolean;
  isAuthorized?: () => boolean;
}

export const useWebContainer = ({ projectId, templateData, canEdit = true, autoStart = true, isAuthorized }: UseWebContainerProps) => {
  const runtime = useSyncExternalStore(webContainerService.subscribe,
    webContainerService.getState, webContainerService.getServerSnapshot);
  const terminalOwner = useRef<TerminalSessions | null>(null);
  const terminalSessions = useMemo(() => {
    const sessions: TerminalSessions = new TerminalSessions(projectId,
      () => canEdit && isAuthorized?.() !== false && terminalOwner.current === sessions ? webContainerService.terminalRuntime(projectId) : null);
    return sessions;
  }, [projectId, canEdit, isAuthorized]);

  useLayoutEffect(() => {
    if (!canEdit) return;
    terminalOwner.current = terminalSessions;
    const disconnect = terminalSessions.connect();
    terminalSessions.openCommandSession();
    return () => {
      terminalOwner.current = null;
      disconnect();
      if (isAuthorized?.() === false) webContainerService.stop(projectId);
    };
  }, [canEdit, terminalSessions, projectId, isAuthorized]);

  useEffect(() => {
    if (!canEdit) return;
    const activeProject = webContainerService.getState().projectId;
    if (activeProject && activeProject !== projectId) webContainerService.teardown();
    void webContainerService.acquire().catch(() => undefined);

    return () => {
      webContainerService.release();
    };
  }, [projectId, canEdit]);

  useEffect(() => {
    if (!templateData || !canEdit || !autoStart) return;
    const files = transformToWebContainerFormat(templateData);
    void webContainerService.setup(projectId, files).catch(() => undefined);
  }, [projectId, templateData, canEdit, autoStart]);

  const writeFileSync = useCallback(
    (filePath: string, content: string) => { if (terminalOwner.current !== terminalSessions || isAuthorized?.() === false) return Promise.reject(new Error("Viewers cannot modify the runtime")); return webContainerService.writeFile(filePath, content, projectId, true); },
    [projectId, terminalSessions, isAuthorized],
  );
  const syncExplorer = useCallback(
    (operation: ExplorerRuntimeOperation) => terminalOwner.current === terminalSessions && isAuthorized?.() !== false
      ? webContainerService.syncExplorer(operation, projectId)
      : Promise.reject(new Error("Viewers cannot modify the runtime")),
    [projectId, terminalSessions, isAuthorized],
  );

  const stop = useCallback(() => { if (terminalOwner.current === terminalSessions) webContainerService.stop(projectId); }, [projectId, terminalSessions]);

  const restart = useCallback(
    (nextTemplateData: TemplateFolder = templateData!, options: { onlyIfActive?: boolean } = {}) => {
      if (!canEdit || isAuthorized?.() === false) return Promise.reject(new Error("Viewers cannot start the runtime"));
      if (!nextTemplateData) return Promise.resolve();
      const snapshot = webContainerService.getState();
      const active = ["booting", "mounting", "installing", "starting", "ready"].includes(snapshot.phase);
      const firstExplicitRun = !autoStart && snapshot.projectId === null && !options.onlyIfActive;
      if (snapshot.projectId !== projectId && !firstExplicitRun) return Promise.resolve();
      if (options.onlyIfActive && !active) return Promise.resolve();
      if (terminalOwner.current !== terminalSessions) return Promise.reject(new Error("Runtime access has changed"));
      if (firstExplicitRun) {
        return webContainerService.setup(projectId, transformToWebContainerFormat(nextTemplateData));
      }
      return webContainerService.restart(
        projectId,
        transformToWebContainerFormat(nextTemplateData),
      );
    },
    [projectId, templateData, canEdit, terminalSessions, autoStart, isAuthorized],
  );

  const active = canEdit && runtime.projectId === projectId;
  return {
    instance: active ? runtime.instance : null,
    runId: active ? runtime.runId : null,
    serverUrl: active ? runtime.serverUrl : null,
    phase: active ? runtime.phase : "idle" as const,
    startup: active ? runtime.startup : null,
    isLoading: active && ["idle", "booting", "mounting", "installing", "starting"].includes(runtime.phase),
    error: active ? runtime.error : null,
    writeFileSync,
    syncExplorer,
    restart,
    stop,
    terminalSessions,
    subscribeOutput: webContainerService.subscribeOutput,
  };
};
