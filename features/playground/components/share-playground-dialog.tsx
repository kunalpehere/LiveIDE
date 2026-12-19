"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Share2, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { InvitationManager } from "./invitation-manager";
import {
  invitePlaygroundCollaborator,
  listPlaygroundCollaborators,
  removePlaygroundCollaborator,
  updatePlaygroundCollaborator,
} from "../actions/collaboration";

type MemberRole = "EDITOR" | "VIEWER";
interface Person { id: string; name: string | null; email: string; image: string | null }
interface Member { id: string; role: MemberRole; user: Person }
interface SharingState { currentRole: "OWNER" | MemberRole; owner: Person | null; members: Member[] }
type MembershipChange = { member: Member; nextRole: MemberRole } | { member: Member; nextRole?: never };
const roleLabel = { EDITOR: "Editor", VIEWER: "Viewer" };

export function SharePlaygroundDialog({ playgroundId }: { playgroundId: string }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<MemberRole>("EDITOR");
  const [sharing, setSharing] = useState<SharingState | null>(null);
  const [proposal, setProposal] = useState<MembershipChange | null>(null);
  const submitting = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);
  const header = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await listPlaygroundCollaborators(playgroundId);
      if (!result.success) { setSharing(null); return toast.error(result.message); }
      setSharing(result.data as SharingState);
    } catch { toast.error("Could not load members. Please try again."); }
    finally { setLoading(false); }
  }, [playgroundId]);

  useEffect(() => { if (open) void load(); }, [open, load]);

  async function invite() {
    setLoading(true);
    try {
      const result = await invitePlaygroundCollaborator(playgroundId, { email, role });
      if (!result.success) return toast.error(result.message);
      setEmail("");
      toast.success("Collaborator added");
      await load();
    } catch { toast.error("Could not add this member. Please try again."); }
    finally { setLoading(false); }
  }

  function propose(change: MembershipChange, trigger: HTMLElement | null) {
    if (!canManage || submitting.current || change.nextRole === change.member.role) return;
    returnFocus.current = trigger;
    setProposal(change);
  }

  async function confirm() {
    if (!proposal || !canManage || submitting.current) return;
    const { member, nextRole } = proposal;
    submitting.current = true;
    setLoading(true);
    try {
      const result = nextRole
        ? await updatePlaygroundCollaborator(playgroundId, member.id, nextRole)
        : await removePlaygroundCollaborator(playgroundId, member.id);
      if (!result.success) return toast.error(result.message);
      toast.success(nextRole ? `Role changed to ${roleLabel[nextRole]}` : "Collaborator removed");
      await load();
    } catch {
      toast.error(nextRole ? "Could not change this role. Please try again." : "Could not remove this member. Please try again.");
    } finally {
      submitting.current = false;
      setLoading(false);
      setProposal(null);
    }
  }

  const canManage = sharing?.currentRole === "OWNER";
  return (
    <Dialog open={open} onOpenChange={next => { if (!submitting.current) setOpen(next); }}>
      <DialogTrigger asChild><Button size="sm" variant="outline"><Share2 className="h-4 w-4" />Share</Button></DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle ref={header} tabIndex={-1}>Share playground</DialogTitle>
          <DialogDescription>Editors can change code. Viewers have read-only access.</DialogDescription>
        </DialogHeader>
        {loading && !sharing ? <Loader2 className="mx-auto h-6 w-6 animate-spin" /> : <div className="space-y-4">
          {canManage && <p className="text-xs text-muted-foreground">Add an existing user by email to grant access immediately, or create an invitation link below.</p>}
          {canManage && <div className="flex flex-wrap gap-2">
            <Input aria-label="Collaborator email" placeholder="collaborator@example.com" value={email} onChange={event => setEmail(event.target.value)} />
            <Select value={role} onValueChange={value => setRole(value as MemberRole)}>
              <SelectTrigger aria-label="New member role" className="w-32"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="EDITOR">Editor</SelectItem><SelectItem value="VIEWER">Viewer</SelectItem></SelectContent>
            </Select>
            <Button onClick={() => void invite()} disabled={!email.trim() || loading}>Add member</Button>
          </div>}
          <div className="space-y-2">
            {sharing?.owner && <PersonRow person={sharing.owner} label="Owner" />}
            {sharing?.members.map(member => <div key={member.id} className="flex items-center gap-2 rounded-md border p-3">
              <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{member.user.name || member.user.email}</p><p className="truncate text-xs text-muted-foreground">{member.user.email}</p></div>
              {canManage ? <>
                <Select disabled={loading} value={member.role} onValueChange={value => propose(
                  { member, nextRole: value as MemberRole }, document.getElementById(`role-${member.id}`))}>
                  <SelectTrigger id={`role-${member.id}`} aria-label={`Role for ${member.user.email}`} className="w-28"><SelectValue /></SelectTrigger>
                  <SelectContent onCloseAutoFocus={event => {
                    if (returnFocus.current?.id === `role-${member.id}`) event.preventDefault();
                  }}><SelectItem value="EDITOR">Editor</SelectItem><SelectItem value="VIEWER">Viewer</SelectItem></SelectContent>
                </Select>
                <Button disabled={loading} size="icon" variant="ghost" aria-label={`Remove ${member.user.email}`}
                  onClick={event => propose({ member }, event.currentTarget)}><Trash2 className="h-4 w-4" /></Button>
              </> : <span className="text-xs text-muted-foreground">{member.role === "EDITOR" ? "Editor" : "Viewer"}</span>}
            </div>)}
          </div>
          {canManage && open && <InvitationManager playgroundId={playgroundId} />}
        </div>}
        <AlertDialog open={Boolean(proposal)} onOpenChange={next => {
          if (!next && !submitting.current) setProposal(null);
        }}>
          <AlertDialogContent onEscapeKeyDown={event => { if (submitting.current) event.preventDefault(); }}
            onCloseAutoFocus={event => {
              event.preventDefault();
              const trigger = returnFocus.current;
              if (trigger?.isConnected && !trigger.matches(":disabled")) trigger.focus();
              else header.current?.focus();
              returnFocus.current = null;
            }}>
            <AlertDialogHeader>
              <AlertDialogTitle>{proposal?.nextRole ? "Confirm role change" : "Remove collaborator?"}</AlertDialogTitle>
              {proposal && <AlertDialogDescription>
                <span className="block break-all font-medium text-foreground">{proposal.member.user.name || proposal.member.user.email}</span>
                {proposal.nextRole ? <>
                  <span className="mt-2 block">Current role: {roleLabel[proposal.member.role]}. Proposed role: {roleLabel[proposal.nextRole]}.</span>
                  {proposal.nextRole === "VIEWER"
                    ? "Viewers can read the workspace and see collaboration activity. Editing, saving and local execution will be disabled."
                    : "Editors can edit and save files and run the workspace locally."}
                </> : "This will revoke workspace access and disconnect the collaborator from active collaboration."}
              </AlertDialogDescription>}
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={loading}>Cancel</AlertDialogCancel>
              <Button disabled={loading} variant={proposal?.nextRole ? "default" : "destructive"} onClick={() => void confirm()}>
                {proposal?.nextRole ? "Confirm role change" : "Remove collaborator"}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

function PersonRow({ person, label }: { person: Person; label: string }) {
  return <div className="flex items-center rounded-md border p-3"><div className="min-w-0 flex-1"><p className="truncate text-sm font-medium">{person.name || person.email}</p><p className="truncate text-xs text-muted-foreground">{person.email}</p></div><span className="text-xs text-muted-foreground">{label}</span></div>;
}
