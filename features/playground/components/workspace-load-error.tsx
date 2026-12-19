import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkspaceDashboardNavigation } from "./workspace-dashboard-navigation";

export function WorkspaceLoadError({ kind, projectId, dirty, hasAdditionalDraft, retry }: {
  kind: "access-unavailable" | "temporary";
  projectId: string;
  dirty: boolean;
  hasAdditionalDraft?: () => boolean;
  retry: () => void;
}) {
  const denied = kind === "access-unavailable";
  return (
    <main className="grid min-h-dvh w-full min-w-0 place-items-center p-4 sm:p-8"
      aria-labelledby="workspace-error-title">
      <section className="w-full min-w-0 max-w-md rounded-lg border bg-card p-5 text-center text-card-foreground shadow-sm sm:p-8">
        <AlertCircle aria-hidden="true" className="mx-auto mb-4 size-10 text-destructive" />
        <h1 id="workspace-error-title" className="text-xl font-semibold">
          {denied ? "Workspace unavailable" : "Could not load the workspace"}
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {denied ? "This workspace is unavailable to your account." : "There was a problem loading the workspace. Please try again."}
        </p>
        <div className="mt-5">
          {denied
            ? <WorkspaceDashboardNavigation projectId={projectId} dirty={dirty} hasAdditionalDraft={hasAdditionalDraft} canSave={false}
                saveAll={async () => undefined} fullLabel />
            : <Button onClick={retry}>Try Again</Button>}
        </div>
      </section>
    </main>
  );
}
