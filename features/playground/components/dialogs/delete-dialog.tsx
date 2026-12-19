import * as React from "react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog"
import { cn } from "@/lib/utils"

interface DeleteDialogProps {
  isOpen: boolean
  setIsOpen: (open: boolean) => void
  title?: string
  description?: string
  itemName?: string
  onConfirm: () => void | boolean | Promise<void | boolean>
  confirmLabel?: string
  cancelLabel?: string
}

export function DeleteDialog({
  isOpen,
  setIsOpen,
  title = "Delete Item",
  description = "Are you sure you want to delete this item? This action cannot be undone.",
  itemName,
  onConfirm,
  confirmLabel = "Delete",
  cancelLabel = "Cancel",
}: DeleteDialogProps) {
  const submitting = React.useRef(false)
  const [pending, setPending] = React.useState(false)

  const confirm = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    if (submitting.current) return
    submitting.current = true
    setPending(true)
    try {
      if (await onConfirm() !== false) setIsOpen(false)
    } catch {
      toast.error("Could not verify the deletion. Review the workspace before retrying.")
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  return (
    <AlertDialog open={isOpen} onOpenChange={open => {
      if (!submitting.current) setIsOpen(open)
    }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>
            {description.replace("{item}", `"${itemName}"`)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            onClick={confirm}
            disabled={pending}
            className={cn(
              "bg-destructive text-destructive-foreground hover:bg-destructive/90"
            )}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
