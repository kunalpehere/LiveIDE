"use client";

import { memo, useCallback, type ComponentProps } from "react";
import { useShallow } from "zustand/react/shallow";
import { useFileExplorer } from "../hooks/useFileExplorer";
import { PlaygroundEditor } from "./playground-editor";

type WorkspaceEditorProps = Omit<ComponentProps<typeof PlaygroundEditor>,
  "activeFile" | "content" | "onContentChange" | "templateData" | "openFilePaths">;

// The only workspace boundary subscribed to the active draft's content.
export const WorkspaceEditor = memo(function WorkspaceEditor(props: WorkspaceEditorProps) {
  const activeFile = useFileExplorer(state => state.openFiles.find(file => file.id === state.activeFileId));
  const templateData = useFileExplorer(state => state.playgroundId === props.playgroundId ? state.templateData : null);
  const openFilePaths = useFileExplorer(useShallow(state => state.openFiles.map(file => file.id)));
  const activeFileId = activeFile?.id;
  const onContentChange = useCallback((value: string) => {
    const state = useFileExplorer.getState();
    if (activeFileId && state.playgroundId === props.playgroundId && state.activeFileId === activeFileId) {
      state.updateFileContent(activeFileId, value);
    }
  }, [activeFileId, props.playgroundId]);
  return <PlaygroundEditor {...props} activeFile={activeFile} content={activeFile?.content || ""}
    templateData={templateData} openFilePaths={openFilePaths} onContentChange={onContentChange} />;
});
