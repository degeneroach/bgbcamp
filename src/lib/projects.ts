import { cache } from "react";
import { notFound } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireCurrentUser } from "@/lib/current-user";
import type { Database, Profile, Project, ProjectMember, Role } from "@/types/database";

// Access rule: owners/admins see every project; members only see projects
// they're listed on (Settings → Members). Returns null for "all projects".
// cache(): layout and page both ask during one request — query runs once.
export const accessibleProjectIds = cache(
  async (
    supabase: SupabaseClient<Database>,
    userId: string,
    role: Role
  ): Promise<Set<string> | null> => {
    if (role === "owner" || role === "admin") return null;
    const { data } = await supabase
      .from("project_members")
      .select("project_id")
      .eq("user_id", userId);
    return new Set((data ?? []).map((r) => r.project_id));
  }
);

// Org-wide items (e.g. message board events) have no project and are
// visible to everyone.
export function canAccessProject(
  ids: Set<string> | null,
  projectId: string | null
): boolean {
  return ids === null || projectId === null || ids.has(projectId);
}

// Server-action guard: confirms the signed-in caller's organization owns the
// project and (for plain members) that they're on its member list. Returns an
// error message, or null when access is fine. Actions must resolve the
// entity's REAL project from the database — never trust a client-sent
// projectId for the permission check itself.
export async function projectAccessError(
  supabase: SupabaseClient<Database>,
  projectId: string
): Promise<string | null> {
  const { userId, role, organization } = await requireCurrentUser();
  const { data: project } = await supabase
    .from("projects")
    .select("id")
    .eq("id", projectId)
    .eq("organization_id", organization.id)
    .maybeSingle();
  if (!project) return "Project not found.";
  const ids = await accessibleProjectIds(supabase, userId, role);
  return canAccessProject(ids, projectId)
    ? null
    : "You don't have access to this project.";
}

// cache(): the project layout AND its child page both resolve the project;
// per-request memoization halves those round trips.
export const getProjectBySlug = cache(
  async (
    supabase: SupabaseClient<Database>,
    organizationId: string,
    slug: string
  ): Promise<Project> => {
    const { data: project } = await supabase
      .from("projects")
      .select("*")
      .eq("organization_id", organizationId)
      .eq("slug", slug)
      .maybeSingle();

    if (!project) {
      notFound();
    }

    // Every /projects/[slug]/* route resolves its project here, so this one
    // check gates direct links to boards, tasks, settings, and activity.
    const { userId, role } = await requireCurrentUser();
    const ids = await accessibleProjectIds(supabase, userId, role);
    if (!canAccessProject(ids, project.id)) {
      notFound();
    }

    return project;
  }
);

export interface ProjectMemberWithProfile extends ProjectMember {
  profiles: Profile;
}

export async function getProjectMembers(
  supabase: SupabaseClient<Database>,
  projectId: string
): Promise<ProjectMemberWithProfile[]> {
  const { data } = await supabase
    .from("project_members")
    .select("*, profiles(*)")
    .eq("project_id", projectId)
    .order("created_at", { ascending: true });

  return (data ?? []) as unknown as ProjectMemberWithProfile[];
}

// Everyone in the organization. This is the pool used for @mentions, task
// assignees, and people filters — for a small internal team, anyone in the
// org should be taggable/assignable on any project without first being added
// to that project's member list.
export async function getOrganizationMembers(
  supabase: SupabaseClient<Database>,
  organizationId: string
): Promise<Profile[]> {
  const { data } = await supabase
    .from("organization_members")
    .select("profiles(*)")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true });

  return (data ?? [])
    .map((row) => (row as unknown as { profiles: Profile | null }).profiles)
    .filter((p): p is Profile => p !== null);
}
