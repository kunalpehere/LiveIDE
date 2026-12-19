import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar"
import { DashboardSidebar } from "@/features/dashboard/dashboard-sidebar"
import { getAllPlaygroundForUser } from "@/features/playground/actions"
import type React from "react"
import UserButton from "@/features/auth/components/user-button"

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const playgroundData = await getAllPlaygroundForUser()

  const technologyIconMap: Record<string, string> = {
    REACT: "Zap",
    NEXTJS: "Lightbulb",
    EXPRESS: "Database",
    VUE: "Compass",
    HONO: "FlameIcon",
    ANGULAR: "Terminal",
  }

  const formattedPlaygroundData =
    playgroundData?.map((item) => ({
      id: item.id,
      name: item.title,
      starred: item.Starmark?.[0]?.isMarked || false,
      icon: technologyIconMap[item.template] || "Code2",
    })) || []

  return (
    <SidebarProvider>
      <div className="flex min-h-dvh w-full min-w-0 bg-background">
        <DashboardSidebar initialPlaygroundData={formattedPlaygroundData} />
        <main className="min-w-0 flex-1">
          <div className="flex min-h-14 items-center gap-2 border-b px-4 py-2 text-sm font-medium sm:px-6">
            <SidebarTrigger className="size-9 md:hidden" aria-label="Toggle project navigation" />
            <span className="md:hidden">LiveIDE</span>
            <div className="ml-auto"><UserButton /></div>
          </div>
          {children}
        </main>
      </div>
    </SidebarProvider>
  )
}
