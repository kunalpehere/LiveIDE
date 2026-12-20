"use client"

import * as React from "react"
import { ChevronRight, File, Folder, Plus, FilePlus, FolderPlus, MoreHorizontal, Trash2, Edit3, Copy } from "lucide-react"

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarRail,
} from "@/components/ui/sidebar"
import { Button } from "@/components/ui/button"
import RenameFolderDialog from "./dialogs/rename-folder-dialog"
import NewFolderDialog from "./dialogs/new-folder-dialog"
import NewFileDialog from "./dialogs/new-file-dialog"
import RenameFileDialog from "./dialogs/rename-file-dialog"
import { formatFilename } from "../libs/filename"
import { DeleteDialog } from "./dialogs/delete-dialog"
import { isTemplateFileSelected, joinTemplateFilePath, normalizeRelativePath } from "@/features/playground/libs"
import { copyExplorerPath, ExplorerEntryMenu } from "./explorer-entry-menu"

// Using the provided interfaces
interface TemplateFile {
  filename: string
  fileExtension: string
  content: string
  id?: string
}

/**
 * Represents a folder in the template structure which can contain files and other folders
 */
interface TemplateFolder {
  folderName: string
  items: (TemplateFile | TemplateFolder)[]
}

// Union type for items in the file system
type TemplateItem = TemplateFile | TemplateFolder

function entryKey(item: TemplateItem) {
  return "folderName" in item ? `folder:${item.folderName}` : `file:${formatFilename(item.filename, item.fileExtension)}`
}

function EntryActionsButton({ name, ...props }: React.ComponentProps<typeof Button> & { name: string }) {
  return <Button {...props} aria-label={`Actions for ${name}`} variant="ghost" size="icon"
    className="size-7 shrink-0 transition-opacity pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100">
    <MoreHorizontal className="h-3 w-3" />
  </Button>
}

interface TemplateFileTreeProps {
  data: TemplateItem
  canEdit: boolean
  inline?: boolean
  onFileSelect?: (file: TemplateFile) => void
  selectedFile?: Pick<TemplateFile, "filename" | "fileExtension"> & { id?: string }
  title?: string
  onAddFile?: (file: TemplateFile, parentPath: string) => void
  onAddFolder?: (folder: TemplateFolder, parentPath: string) => void
  onDeleteFile?: (file: TemplateFile, parentPath: string) => void | Promise<boolean>
  onDeleteFolder?: (folder: TemplateFolder, parentPath: string) => void | Promise<boolean>
  onRenameFile?: (file: TemplateFile, newFilename: string, newExtension: string, parentPath: string) => void
  onRenameFolder?: (folder: TemplateFolder, newFolderName: string, parentPath: string) => void
}

export function TemplateFileTree({
  data,
  canEdit,
  inline = false,
  onFileSelect,
  selectedFile,
  title = "Files Explorer",
  onAddFile,
  onAddFolder,
  onDeleteFile,
  onDeleteFolder,
  onRenameFile,
  onRenameFolder,
}: TemplateFileTreeProps) {
  const isRootFolder = data && typeof data === "object" && "folderName" in data
  const [isNewFileDialogOpen, setIsNewFileDialogOpen] = React.useState(false)
  const [isNewFolderDialogOpen, setIsNewFolderDialogOpen] = React.useState(false)
  const grant = React.useMemo(() => canEdit ? Symbol() : null, [canEdit])
  const committedGrant = React.useRef<symbol | null>(null)
  // Callbacks retained by a dialog must respect the current committed permission.
  React.useLayoutEffect(() => {
    committedGrant.current = grant
    return () => { committedGrant.current = null }
  }, [grant])
  const canMutate = React.useCallback(() => grant !== null && committedGrant.current === grant, [grant])

  React.useEffect(() => {
    if (!canEdit) {
      setIsNewFileDialogOpen(false)
      setIsNewFolderDialogOpen(false)
    }
  }, [canEdit])

  const handleAddRootFile = () => {
    if (!canMutate()) return
    setIsNewFileDialogOpen(true)
  }

  const handleAddRootFolder = () => {
    if (!canMutate()) return
    setIsNewFolderDialogOpen(true)
  }

  const handleCreateFile = (filename: string, extension: string) => {
    if (!canMutate()) return
    if (onAddFile && isRootFolder) {
      const newFile: TemplateFile = {
        filename,
        fileExtension: extension,
        content: "",
      }
      onAddFile(newFile, "")
    }
    setIsNewFileDialogOpen(false)
  }

  const handleCreateFolder = (folderName: string) => {
    if (!canMutate()) return
    if (onAddFolder && isRootFolder) {
      const newFolder: TemplateFolder = {
        folderName,
        items: [],
      }
      onAddFolder(newFolder, "")
    }
    setIsNewFolderDialogOpen(false)
  }

  return (
    <Sidebar collapsible={inline ? "none" : undefined}>
      <SidebarContent>
        <SidebarGroup>
          <ExplorerEntryMenu key={String(canEdit)} label="Workspace root actions"
            target={<SidebarGroupLabel tabIndex={canEdit ? -1 : undefined}>{title}</SidebarGroupLabel>}
            toolbar={<SidebarGroupAction aria-label="Explorer actions"><Plus className="size-4" /></SidebarGroupAction>}
            actions={canEdit && isRootFolder ? [
              ...(onAddFile ? [{ label: "New File", icon: FilePlus, run: handleAddRootFile }] : []),
              ...(onAddFolder ? [{ label: "New Folder", icon: FolderPlus, run: handleAddRootFolder }] : []),
            ] : []}
          />
          <SidebarGroupContent>
            <SidebarMenu>
              {isRootFolder ? (
                (data as TemplateFolder).items.map(child => (
                  <TemplateNode
                    key={entryKey(child)}
                    item={child}
                    canEdit={canEdit}
                    canMutate={canMutate}
                    onFileSelect={onFileSelect}
                    selectedFile={selectedFile}
                    level={0}
                    path=""
                    onAddFile={onAddFile}
                    onAddFolder={onAddFolder}
                    onDeleteFile={onDeleteFile}
                    onDeleteFolder={onDeleteFolder}
                    onRenameFile={onRenameFile}
                    onRenameFolder={onRenameFolder}
                  />
                ))
              ) : (
                <TemplateNode
                  item={data}
                  canEdit={canEdit}
                  canMutate={canMutate}
                  onFileSelect={onFileSelect}
                  selectedFile={selectedFile}
                  level={0}
                  path=""
                  onAddFile={onAddFile}
                  onAddFolder={onAddFolder}
                  onDeleteFile={onDeleteFile}
                  onDeleteFolder={onDeleteFolder}
                  onRenameFile={onRenameFile}
                  onRenameFolder={onRenameFolder}
                />
              )}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      {!inline && <SidebarRail />}

      <NewFileDialog
        isOpen={canEdit && isNewFileDialogOpen}
        onClose={() => setIsNewFileDialogOpen(false)}
        onCreateFile={handleCreateFile}
      />

      <NewFolderDialog
        isOpen={canEdit && isNewFolderDialogOpen}
        onClose={() => setIsNewFolderDialogOpen(false)}
        onCreateFolder={handleCreateFolder}
      />
    </Sidebar>
  )
}

interface TemplateNodeProps {
  item: TemplateItem
  canEdit: boolean
  canMutate: () => boolean
  onFileSelect?: (file: TemplateFile) => void
  selectedFile?: Pick<TemplateFile, "filename" | "fileExtension"> & { id?: string }
  level: number
  path?: string
  onAddFile?: (file: TemplateFile, parentPath: string) => void
  onAddFolder?: (folder: TemplateFolder, parentPath: string) => void
  onDeleteFile?: (file: TemplateFile, parentPath: string) => void | Promise<boolean>
  onDeleteFolder?: (folder: TemplateFolder, parentPath: string) => void | Promise<boolean>
  onRenameFile?: (file: TemplateFile, newFilename: string, newExtension: string, parentPath: string) => void
  onRenameFolder?: (folder: TemplateFolder, newFolderName: string, parentPath: string) => void
}

function TemplateNode({
  item,
  canEdit,
  canMutate,
  onFileSelect,
  selectedFile,
  level,
  path = "",
  onAddFile,
  onAddFolder,
  onDeleteFile,
  onDeleteFolder,
  onRenameFile,
  onRenameFolder,
}: TemplateNodeProps) {
  const isValidItem = item && typeof item === "object"
  const isFolder = isValidItem && "folderName" in item
  const [isNewFileDialogOpen, setIsNewFileDialogOpen] = React.useState(false)
  const [isNewFolderDialogOpen, setIsNewFolderDialogOpen] = React.useState(false)
  const [isRenameDialogOpen, setIsRenameDialogOpen] = React.useState(false)
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = React.useState(false)
  const [isOpen, setIsOpen] = React.useState(level < 2)
  React.useEffect(() => {
    if (!canEdit) {
      setIsNewFileDialogOpen(false)
      setIsNewFolderDialogOpen(false)
      setIsRenameDialogOpen(false)
      setIsDeleteDialogOpen(false)
    }
  }, [canEdit])

  if (!isValidItem) return null

  if (!isFolder) {
    const file = item as TemplateFile
    const fileName = formatFilename(file.filename, file.fileExtension)

    const candidatePath = joinTemplateFilePath(path, file.filename, file.fileExtension)
    const isSelected = isTemplateFileSelected(selectedFile, candidatePath)
    const openFile = () => onFileSelect?.({ ...file, id: candidatePath })

    const handleRename = () => {
      if (!canMutate()) return
      setIsRenameDialogOpen(true)
    }

    const handleDelete = () => {
      if (!canMutate()) return
      setIsDeleteDialogOpen(true)
    }

    const confirmDelete = () => {
      if (!canMutate()) return false
      return onDeleteFile?.(file, path)
    }

    const handleRenameSubmit = (newFilename: string, newExtension: string) => {
      if (!canMutate()) return
      onRenameFile?.(file, newFilename, newExtension, path)
      setIsRenameDialogOpen(false)
    }

    return (
      <SidebarMenuItem>
        <div className="flex items-center group">
          <ExplorerEntryMenu key={String(canEdit)} label={`File actions for ${candidatePath}`}
            target={<SidebarMenuButton isActive={isSelected} onClick={openFile} className="flex-1">
              <File className="h-4 w-4 mr-2 shrink-0" />
              <span>{fileName}</span>
            </SidebarMenuButton>}
            toolbar={<EntryActionsButton name={fileName} />}
            actions={[
              ...(onFileSelect ? [{ label: "Open File", icon: File, run: openFile }] : []),
              { label: "Copy Relative Path", icon: Copy, run: () => { void copyExplorerPath(candidatePath) } },
              ...(canEdit && onRenameFile ? [{ label: "Rename", icon: Edit3, run: handleRename }] : []),
              ...(canEdit && onDeleteFile ? [{ label: "Delete", icon: Trash2, run: handleDelete, destructive: true }] : []),
            ]}
          />
        </div>

        <RenameFileDialog
          isOpen={canEdit && isRenameDialogOpen}
          onClose={() => setIsRenameDialogOpen(false)}
          onRename={handleRenameSubmit}
          currentFilename={file.filename}
          currentExtension={file.fileExtension}
        />

      <DeleteDialog
      isOpen={canEdit && isDeleteDialogOpen}
      setIsOpen={setIsDeleteDialogOpen}
      onConfirm={confirmDelete}
      title="Delete File"
      description={`Are you sure you want to delete "${fileName}"? This action cannot be undone.`}
      itemName={fileName}
      confirmLabel="Delete"
      cancelLabel="Cancel"
      />
      </SidebarMenuItem>
    )
  } else {
    const folder = item as TemplateFolder
    const folderName = folder.folderName
    const currentPath = normalizeRelativePath(path ? `${path}/${folderName}` : folderName)

    const handleAddFile = () => {
      if (!canMutate()) return
      setIsNewFileDialogOpen(true)
    }

    const handleAddFolder = () => {
      if (!canMutate()) return
      setIsNewFolderDialogOpen(true)
    }

    const handleRename = () => {
      if (!canMutate()) return
      setIsRenameDialogOpen(true)
    }

    const handleDelete = () => {
      if (!canMutate()) return
      setIsDeleteDialogOpen(true)
    }

    const confirmDelete = () => {
      if (!canMutate()) return false
      return onDeleteFolder?.(folder, path)
    }

    const handleCreateFile = (filename: string, extension: string) => {
      if (!canMutate()) return
      if (onAddFile) {
        const newFile: TemplateFile = {
          filename,
          fileExtension: extension,
          content: "",
        }
        onAddFile(newFile, currentPath)
      }
      setIsNewFileDialogOpen(false)
    }

    const handleCreateFolder = (folderName: string) => {
      if (!canMutate()) return
      if (onAddFolder) {
        const newFolder: TemplateFolder = {
          folderName,
          items: [],
        }
        onAddFolder(newFolder, currentPath)
      }
      setIsNewFolderDialogOpen(false)
    }

    const handleRenameSubmit = (newFolderName: string) => {
      if (!canMutate()) return
      onRenameFolder?.(folder, newFolderName, path)
      setIsRenameDialogOpen(false)
    }

    return (
      <SidebarMenuItem>
        <Collapsible
          open={isOpen}
          onOpenChange={setIsOpen}
          className="group/collapsible [&[data-state=open]>div>button>svg:first-child]:rotate-90"
        >
          <div className="flex items-center group">
            <ExplorerEntryMenu key={String(canEdit)} label={`Folder actions for ${currentPath}`}
              target={<CollapsibleTrigger asChild>
                <SidebarMenuButton className="flex-1">
                  <ChevronRight className="transition-transform" />
                  <Folder className="h-4 w-4 mr-2 shrink-0" />
                  <span>{folderName}</span>
                </SidebarMenuButton>
              </CollapsibleTrigger>}
              toolbar={<EntryActionsButton name={folderName} />}
              actions={[
                ...(canEdit && onAddFile ? [{ label: "New File", icon: FilePlus, run: handleAddFile }] : []),
                ...(canEdit && onAddFolder ? [{ label: "New Folder", icon: FolderPlus, run: handleAddFolder }] : []),
                { label: "Copy Relative Path", icon: Copy, run: () => { void copyExplorerPath(currentPath) } },
                ...(canEdit && onRenameFolder ? [{ label: "Rename", icon: Edit3, run: handleRename }] : []),
                ...(canEdit && onDeleteFolder ? [{ label: "Delete", icon: Trash2, run: handleDelete, destructive: true }] : []),
              ]}
            />
          </div>

          <CollapsibleContent>
            <SidebarMenuSub>
              {folder.items.map(childItem => (
                <TemplateNode
                  key={entryKey(childItem)}
                  item={childItem}
                  canEdit={canEdit}
                  canMutate={canMutate}
                  onFileSelect={onFileSelect}
                  selectedFile={selectedFile}
                  level={level + 1}
                  path={currentPath}
                  onAddFile={onAddFile}
                  onAddFolder={onAddFolder}
                  onDeleteFile={onDeleteFile}
                  onDeleteFolder={onDeleteFolder}
                  onRenameFile={onRenameFile}
                  onRenameFolder={onRenameFolder}
                />
              ))}
            </SidebarMenuSub>
          </CollapsibleContent>
        </Collapsible>

        <NewFileDialog
          isOpen={canEdit && isNewFileDialogOpen}
          onClose={() => setIsNewFileDialogOpen(false)}
          onCreateFile={handleCreateFile}
        />

        <NewFolderDialog
          isOpen={canEdit && isNewFolderDialogOpen}
          onClose={() => setIsNewFolderDialogOpen(false)}
          onCreateFolder={handleCreateFolder}
        />

        <RenameFolderDialog
          isOpen={canEdit && isRenameDialogOpen}
          onClose={() => setIsRenameDialogOpen(false)}
          onRename={handleRenameSubmit}
          currentFolderName={folderName}
        />

      <DeleteDialog
      isOpen={canEdit && isDeleteDialogOpen}
      setIsOpen={setIsDeleteDialogOpen}
      onConfirm={confirmDelete}
      title="Delete Folder"
      description={`Are you sure you want to delete "${folderName}" and all its contents? This action cannot be undone.`}
      itemName={folderName}
      confirmLabel="Delete"
      cancelLabel="Cancel"
      />
      </SidebarMenuItem>
    )
  }
}
