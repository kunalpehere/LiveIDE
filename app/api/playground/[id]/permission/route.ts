import { requirePlaygroundAccess, getAuthorizationStatus } from "@/features/playground/lib/authorization";
import { playgroundIdSchema } from "@/features/playground/lib/validation";
import { observeRoute } from "@/lib/observe-route";

const headers = { "Cache-Control": "private, no-store" };

async function handleGET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = playgroundIdSchema.safeParse((await params).id);
  if (!id.success) return Response.json({ code: "ACCESS_UNAVAILABLE" }, { status: 404, headers });
  try {
    const { role } = await requirePlaygroundAccess(id.data);
    return Response.json({ role }, { headers });
  } catch (error) {
    const status = getAuthorizationStatus(error);
    if (status !== 500) return Response.json({ code: "ACCESS_UNAVAILABLE" }, { status: 404, headers });
    throw error;
  }
}

export const GET = observeRoute("/api/playground/[id]/permission", handleGET);
