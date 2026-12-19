"use client";

import { useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { isWorkspaceMutationPending, useFileExplorer } from "../hooks/useFileExplorer";

interface NavigationProps {
  projectId: string;
  dirty: boolean;
  canSave: boolean;
  saveAll: (canContinue: () => boolean) => Promise<"saved" | undefined>;
  fullLabel?: boolean;
  hasAdditionalDraft?: () => boolean;
}

export function WorkspaceDashboardNavigation({ projectId, dirty, canSave, saveAll, fullLabel, hasAdditionalDraft }: NavigationProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [navigating, startTransition] = useTransition();
  const scope = useRef<object | null>(null);
  const savingRequest = useRef(false);
  const departure = useRef<number | null>(null);
  const permission = useRef(canSave);
  const link = useRef<HTMLAnchorElement>(null);

  useLayoutEffect(() => {
    scope.current = {};
    return () => {
      scope.current = null;
      const generation = departure.current;
      if (generation === null) return;
      // Let editor and collaboration subscriptions detach before clearing local tabs.
      queueMicrotask(() => {
        const workspace = useFileExplorer.getState();
        if (workspace.playgroundId === projectId && workspace.workspaceGeneration === generation) workspace.setPlaygroundId("");
      });
    };
  }, [projectId]);

  useLayoutEffect(() => { permission.current = canSave; }, [canSave]);
  useEffect(() => { if (!navigating) departure.current = null; }, [navigating]);

  useEffect(() => {
    if (!dirty && !hasAdditionalDraft) return;
    function beforeUnload(event: BeforeUnloadEvent) {
      const workspace = useFileExplorer.getState();
      if (workspace.playgroundId !== projectId ||
          (!workspace.openFiles.some(file => file.hasUnsavedChanges) && !hasAdditionalDraft?.())) return;
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty, projectId, hasAdditionalDraft]);

  function navigate() {
    const workspace = useFileExplorer.getState();
    if (!scope.current || workspace.playgroundId !== projectId || departure.current !== null) return;
    if (isWorkspaceMutationPending(projectId)) {
      toast.info("Wait for the current workspace change to finish before leaving.");
      return;
    }
    departure.current = workspace.workspaceGeneration;
    startTransition(() => router.push("/dashboard"));
  }

  function requestLeave() {
    if (savingRequest.current || departure.current !== null) return;
    const workspace = useFileExplorer.getState();
    if (workspace.playgroundId !== projectId) return;
    if (workspace.openFiles.some(file => file.hasUnsavedChanges) || hasAdditionalDraft?.()) {
      setSaveFailed(false);
      setOpen(true);
    } else navigate();
  }

  async function saveAndLeave() {
    const mounted = scope.current;
    if (!mounted || !permission.current || savingRequest.current || departure.current !== null) return;
    const { workspaceGeneration } = useFileExplorer.getState();
    const stillCurrent = () => scope.current === mounted &&
      useFileExplorer.getState().playgroundId === projectId &&
      useFileExplorer.getState().workspaceGeneration === workspaceGeneration;
    const canContinue = () => stillCurrent() && permission.current;
    savingRequest.current = true;
    setSaving(true);
    setSaveFailed(false);
    try {
      const result = await saveAll(canContinue);
      if (!stillCurrent()) return;
      const hasDrafts = useFileExplorer.getState().openFiles.some(file => file.hasUnsavedChanges);
      if (result === "saved" && canContinue() && !hasDrafts && !hasAdditionalDraft?.()) navigate();
      else setSaveFailed(true);
    } catch {
      if (stillCurrent()) setSaveFailed(true);
    } finally {
      if (stillCurrent()) {
        savingRequest.current = false;
        setSaving(false);
      }
    }
  }

  return (
    <>
      <Button asChild variant="ghost" size="sm" className="h-9 min-w-9 shrink-0 px-2">
        <Link ref={link} href="/dashboard" prefetch={false} aria-label="Back to Dashboard" onNavigate={event => {
          event.preventDefault();
          requestLeave();
        }}>
          <ArrowLeft className="size-4" />
          <span className={fullLabel ? undefined : "hidden sm:inline"}>{fullLabel ? "Back to Dashboard" : "Dashboard"}</span>
        </Link>
      </Button>
      <Dialog open={open} onOpenChange={next => { if (!savingRequest.current && departure.current === null) setOpen(next); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md" onCloseAutoFocus={event => {
          event.preventDefault();
          if (departure.current === null) link.current?.focus();
        }}>
          <DialogHeader>
            <DialogTitle>Leave with unsaved changes?</DialogTitle>
            <DialogDescription>
              Save all open drafts before leaving, or leave and discard the drafts from this tab. Edits already shared with collaborators remain shared.
            </DialogDescription>
          </DialogHeader>
          {saveFailed && <p role="alert" className="text-sm text-destructive">Save and leave could not complete. Review the save message and your remaining drafts before trying again.</p>}
          <DialogFooter className="sm:flex-wrap">
            <Button variant="outline" disabled={saving || navigating} onClick={() => setOpen(false)}>Cancel</Button>
            <Button variant="outline" disabled={saving || navigating} onClick={navigate}>Discard changes and leave</Button>
            {canSave && !hasAdditionalDraft?.() && <Button disabled={saving || navigating} onClick={() => { void saveAndLeave(); }}>{saving ? "Saving…" : "Save and leave"}</Button>}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
