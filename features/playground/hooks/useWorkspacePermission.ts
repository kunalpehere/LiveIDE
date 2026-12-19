import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { PlaygroundAccessRole } from "../lib/authorization";

export const PERMISSION_INTERVAL_MS = 15_000;
type Grant = PlaygroundAccessRole | "unavailable";
type Snapshot = { id: string; grant?: Grant; uncertain: boolean; epoch: number };
type Scope = {
  snapshot: Snapshot;
  controller?: AbortController;
  timeout?: ReturnType<typeof setTimeout>;
  repeat: boolean;
  active: boolean;
};

export async function readWorkspaceGrant(id: string, signal?: AbortSignal): Promise<Grant> {
  const response = await fetch(`/api/playground/${encodeURIComponent(id)}/permission`, { signal, cache: "no-store" });
  const body: { role?: unknown; code?: unknown } = await response.json();
  if (response.status === 404 && body.code === "ACCESS_UNAVAILABLE") return "unavailable";
  if (response.ok && (body.role === "OWNER" || body.role === "EDITOR" || body.role === "VIEWER")) return body.role;
  throw new Error("Workspace permission check failed");
}

function initial(id: string): Snapshot { return { id, uncertain: false, epoch: 0 }; }
function mayEdit(role?: Grant) { return role === "OWNER" || role === "EDITOR"; }

export const WorkspacePermissionContext = createContext<{
  epoch: number;
  onAuthorizationRejected?: () => void;
  isCurrent?: (epoch: number) => boolean;
  notesDraft?: RefObject<string | null>;
}>({ epoch: 0 });

export function useWorkspacePermission(id: string, loadedRole?: PlaygroundAccessRole) {
  const scope = useRef<Scope | null>(null);
  const [snapshot, setSnapshot] = useState(() => initial(id));
  useLayoutEffect(() => {
    const current: Scope = { snapshot: initial(id), repeat: false, active: true };
    scope.current = current;
    return () => {
      current.active = false;
      current.controller?.abort();
      clearTimeout(current.timeout);
    };
  }, [id]);

  const check = useCallback(function check() {
    const current = scope.current;
    if (current?.snapshot.id !== id || !current.active || current.controller || current.snapshot.grant === "unavailable") return;
    const controller = new AbortController();
    current.controller = controller;
    const epoch = current.snapshot.epoch;
    current.timeout = setTimeout(() => controller.abort(), 8_000);
    void readWorkspaceGrant(id, controller.signal).then(grant => {
      if (scope.current !== current || !current.active || controller.signal.aborted || current.snapshot.epoch !== epoch) return;
      const prior = current.snapshot.grant ?? loadedRole;
      current.snapshot = { id, grant, uncertain: false, epoch: epoch + Number(prior !== grant) };
      setSnapshot(current.snapshot);
    }).catch(() => {
      // A transient failure cannot confirm revocation or clear uncertainty.
    }).finally(() => {
      clearTimeout(current.timeout);
      current.timeout = undefined;
      current.controller = undefined;
      if (scope.current === current && current.repeat) {
        current.repeat = false;
        check();
      }
    });
  }, [id, loadedRole]);

  const onAuthorizationRejected = useCallback(() => {
    const current = scope.current;
    if (current?.snapshot.id !== id || !current.active || current.snapshot.uncertain || current.snapshot.grant === "unavailable") return;
    current.snapshot = { ...current.snapshot, uncertain: true, epoch: current.snapshot.epoch + 1 };
    setSnapshot(current.snapshot);
    if (current.controller) current.repeat = true;
    else check();
  }, [id, check]);

  const state = snapshot.id === id ? snapshot : initial(id);
  const unavailable = state.grant === "unavailable";
  useEffect(() => {
    if (!loadedRole || unavailable) return;
    const visibleCheck = () => { if (document.visibilityState === "visible") check(); };
    const timer = setInterval(visibleCheck, PERMISSION_INTERVAL_MS);
    window.addEventListener("focus", visibleCheck);
    document.addEventListener("visibilitychange", visibleCheck);
    window.addEventListener("online", visibleCheck);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", visibleCheck);
      document.removeEventListener("visibilitychange", visibleCheck);
      window.removeEventListener("online", visibleCheck);
    };
  }, [loadedRole, unavailable, check]);

  const isCurrent = useCallback((epoch: number) => {
    const current = scope.current?.snapshot;
    return current?.id === id && current.epoch === epoch && !current.uncertain && current.grant !== "unavailable";
  }, [id]);
  const canSubmit = useCallback(() => {
    const current = scope.current?.snapshot;
    return scope.current?.active === true && current?.id === id && !current.uncertain && mayEdit(current.grant ?? loadedRole);
  }, [id, loadedRole]);

  const role = unavailable ? undefined : (state.grant as PlaygroundAccessRole | undefined) ?? loadedRole;
  return { role, unavailable, canEdit: !state.uncertain && mayEdit(role), uncertain: state.uncertain,
    epoch: state.epoch, onAuthorizationRejected, isCurrent, canSubmit, check };
}
