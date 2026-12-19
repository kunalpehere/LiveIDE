"use client";

import { useState, type ReactElement } from "react";
import { type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { assertRuntimePath } from "@/features/webcontainers/service/runtime-filesystem";

interface ExplorerAction {
  label: string;
  icon: LucideIcon;
  run: () => void;
  destructive?: boolean;
}

export async function copyExplorerPath(path: string) {
  try {
    assertRuntimePath(path);
  } catch {
    toast.error("Could not copy an invalid workspace path");
    return;
  }

  try {
    await navigator.clipboard.writeText(path);
    toast.success("Relative path copied");
  } catch {
    toast.error("Could not copy the relative path", { description: "Check your browser's clipboard permissions." });
  }
}

export function ExplorerEntryMenu({ label, target, toolbar, actions }: {
  label: string;
  target: ReactElement;
  toolbar: ReactElement;
  actions: ExplorerAction[];
}) {
  const [keyboardMenuOpen, setKeyboardMenuOpen] = useState(false);
  if (actions.length === 0) return target;

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild onContextMenu={event => event.currentTarget.focus({ preventScroll: true })}
          onKeyDown={event => {
            if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
              event.preventDefault();
              setKeyboardMenuOpen(true);
            }
          }}>
          {target}
        </ContextMenuTrigger>
        <ContextMenuContent aria-label={label} collisionPadding={8} className="max-w-[calc(100vw-1rem)]">
          {actions.map(({ label, icon: Icon, run, destructive }) => (
            <ContextMenuItem key={label} variant={destructive ? "destructive" : "default"} onSelect={run}>
              <Icon aria-hidden="true" />{label}
            </ContextMenuItem>
          ))}
        </ContextMenuContent>
      </ContextMenu>
      <DropdownMenu open={keyboardMenuOpen} onOpenChange={setKeyboardMenuOpen}>
        <DropdownMenuTrigger asChild>{toolbar}</DropdownMenuTrigger>
        <DropdownMenuContent aria-labelledby={undefined} aria-label={label} align="end" collisionPadding={8} className="max-w-[calc(100vw-1rem)]">
          {actions.map(({ label, icon: Icon, run, destructive }) => (
            <DropdownMenuItem key={label} variant={destructive ? "destructive" : "default"} onSelect={run}>
              <Icon aria-hidden="true" />{label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
