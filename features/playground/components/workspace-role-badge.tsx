import { Badge } from "@/components/ui/badge";
import type { PlaygroundAccessRole } from "../lib/authorization";

const roles = {
  OWNER: { label: "Owner", style: "border-primary/40 bg-primary/10 text-foreground" },
  EDITOR: { label: "Editor", style: "border-sky-500/50 bg-sky-500/10 text-foreground" },
  VIEWER: { label: "Viewer", style: "border-border bg-muted text-foreground" },
};

export function WorkspaceRoleBadge({ role }: { role: PlaygroundAccessRole }) {
  const { label, style } = roles[role];
  return <Badge variant="outline" className={`shrink-0 px-2 py-0.5 text-xs ${style}`}>{label}</Badge>;
}
