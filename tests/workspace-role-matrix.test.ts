import { beforeEach, expect, it, vi } from "vitest";

const currentUser = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/features/auth/actions", () => ({ currentUser }));
vi.mock("@/lib/db", async () => ({ db: (await import("@/lib/mock-db")).mockDb }));

import { mockDb } from "@/lib/mock-db";
import { deleteProjectById, getPlaygroundById, SaveUpdatedCode } from "@/features/playground/actions";
import {
  invitePlaygroundCollaborator, removePlaygroundCollaborator, updatePlaygroundCollaborator,
} from "@/features/playground/actions/collaboration";

const owner = { id: "mock-user-1", role: "USER" };
const outsider = { id: "mock-user-2", role: "ADMIN" };
const tree = { folderName: "Root", items: [{ filename: "README", fileExtension: "md", content: "fixture" }] };
const create = () => mockDb.playground.create({ data: {
  title: "Role verification fixture", template: "REACT", userId: owner.id,
} });
beforeEach(() => currentUser.mockResolvedValue(owner));

it("permits owner and editor saves while enforcing current membership and owner-only mutations", async () => {
  const project = await create();
  const other = await create();
  const member = await invitePlaygroundCollaborator(project.id, { email: "collaborator@example.com", role: "EDITOR" });
  expect(member.success).toBe(true);
  if (!member.success) throw new Error("Missing fixture membership");
  const id = member.data.id;

  const initial = await SaveUpdatedCode(project.id, tree);
  expect(initial.success).toBe(true);
  if (!initial.success) throw new Error("Owner save failed");
  currentUser.mockResolvedValue(outsider);
  expect(await getPlaygroundById(project.id)).toMatchObject({ accessRole: "EDITOR" });
  const saved = await SaveUpdatedCode(project.id, tree, initial.data.version);
  expect(saved.success).toBe(true);
  if (!saved.success) throw new Error("Editor save failed");
  await expect(getPlaygroundById(other.id)).rejects.toMatchObject({ name: "AuthorizationError" });
  const ownerOperations = () => [
    invitePlaygroundCollaborator(project.id, { email: "collaborator@example.com", role: "EDITOR" }),
    updatePlaygroundCollaborator(project.id, id, "EDITOR"),
    removePlaygroundCollaborator(project.id, id),
    deleteProjectById(project.id),
  ];
  for (const result of await Promise.all(ownerOperations())) expect(result).toMatchObject({ success: false, code: "FORBIDDEN" });

  currentUser.mockResolvedValue(owner);
  expect(await updatePlaygroundCollaborator(other.id, id, "VIEWER")).toMatchObject({ success: false, code: "MEMBER_NOT_FOUND" });
  expect(await updatePlaygroundCollaborator(project.id, id, "OWNER")).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
  expect(await updatePlaygroundCollaborator(project.id, id, "VIEWER")).toMatchObject({ success: true });
  currentUser.mockResolvedValue(outsider);
  expect(await getPlaygroundById(project.id)).toMatchObject({ accessRole: "VIEWER" });
  expect(await SaveUpdatedCode(project.id, tree, saved.data.version)).toMatchObject({ success: false, code: "FORBIDDEN" });
  for (const result of await Promise.all(ownerOperations())) expect(result).toMatchObject({ success: false, code: "FORBIDDEN" });
  expect(await mockDb.templateFile.findUnique({ where: { playgroundId: project.id } })).toMatchObject({
    content: tree, version: saved.data.version,
  });

  currentUser.mockResolvedValue(owner);
  expect(await removePlaygroundCollaborator(project.id, id)).toMatchObject({ success: true });
  currentUser.mockResolvedValue(outsider);
  await expect(getPlaygroundById(project.id)).rejects.toMatchObject({ name: "AuthorizationError" });
  currentUser.mockResolvedValue(owner);
  expect(await deleteProjectById(project.id)).toMatchObject({ success: true });
});
