import { requireCurrentUser } from "@/lib/current-user";
import { createClient } from "@/lib/supabase/server";
import { ProjectCard, type ProjectCardActivity } from "@/components/project-card";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { ArchivedProjectsSection } from "@/components/archived-projects-section";
import { ActivityTicker, type TickerItem } from "@/components/activity-ticker";
import { accessibleProjectIds, canAccessProject } from "@/lib/projects";
import { activitySummary } from "@/lib/activity-summary";
import { describeActivity } from "@/lib/activity-display";
import { displayName } from "@/lib/display-name";
import type { ActivityEvent, Profile, Project } from "@/types/database";

export default async function DashboardPage() {
  const { userId, organization, role } = await requireCurrentUser();
  const supabase = await createClient();
  const accessIds = await accessibleProjectIds(supabase, userId, role);

  const [{ data: projects }, { data: favorites }, { data: archivedProjects }] = await Promise.all([
    supabase
      .from("projects")
      .select("*")
      .eq("organization_id", organization.id)
      .eq("archived", false)
      .order("created_at", { ascending: true }),
    supabase.from("project_favorites").select("project_id").eq("user_id", userId),
    supabase
      .from("projects")
      .select("*")
      .eq("organization_id", organization.id)
      .eq("archived", true)
      .order("updated_at", { ascending: false }),
  ]);

  const projectList = ((projects ?? []) as Project[]).filter((p) =>
    canAccessProject(accessIds, p.id)
  );
  const projectIds = projectList.map((p) => p.id);
  const visibleArchived = ((archivedProjects as Project[]) ?? []).filter((p) =>
    canAccessProject(accessIds, p.id)
  );
  const favoriteIds = new Set((favorites ?? []).map((f) => f.project_id));

  const [{ data: memberRows }, { data: recentEvents }, { data: tickerEvents }] = await Promise.all([
    projectIds.length
      ? supabase
          .from("project_members")
          .select("project_id, profiles(*)")
          .in("project_id", projectIds)
      : Promise.resolve({ data: [] as { project_id: string; profiles: Profile | null }[] }),
    projectIds.length
      ? supabase
          .from("activity_events")
          .select("*, actor:profiles!actor_id(full_name, email)")
          .eq("organization_id", organization.id)
          .not("project_id", "is", null)
          .order("created_at", { ascending: false })
          .limit(150)
      : Promise.resolve({ data: [] as (ActivityEvent & { actor: Pick<Profile, "full_name" | "email"> | null })[] }),
    // Ticker: org-wide (board posts/comments included — no project filter),
    // newest first, capped at 10.
    supabase
      .from("activity_events")
      .select("*, actor:profiles!actor_id(*)")
      .eq("organization_id", organization.id)
      .order("created_at", { ascending: false })
      .limit(8),
  ]);

  const membersByProject = new Map<string, Profile[]>();
  for (const row of (memberRows ?? []) as { project_id: string; profiles: Profile | null }[]) {
    if (!row.profiles) continue;
    const list = membersByProject.get(row.project_id) ?? [];
    list.push(row.profiles);
    membersByProject.set(row.project_id, list);
  }

  const latestActivityByProject = new Map<string, ProjectCardActivity>();
  for (const event of (recentEvents ?? []) as (ActivityEvent & {
    actor: Pick<Profile, "full_name" | "email"> | null;
  })[]) {
    if (!event.project_id || latestActivityByProject.has(event.project_id)) continue;
    const actorName = displayName(event.actor);
    latestActivityByProject.set(event.project_id, {
      summary: `${actorName} ${activitySummary(event)}`,
      createdAt: event.created_at,
    });
  }

  const favoriteProjects = projectList.filter((p) => favoriteIds.has(p.id));
  const otherProjects = projectList.filter((p) => !favoriteIds.has(p.id));

  const slugById = new Map<string, string>();
  for (const p of [...projectList, ...((archivedProjects as Project[]) ?? [])]) {
    slugById.set(p.id, p.slug);
  }
  const tickerItems: TickerItem[] = (
    (tickerEvents ?? []) as unknown as (ActivityEvent & { actor: Profile | null })[]
  )
    .filter((event) => canAccessProject(accessIds, event.project_id))
    .map((event) => {
    const d = describeActivity(
      event,
      event.project_id ? (slugById.get(event.project_id) ?? null) : null
    );
    return {
      id: event.id,
      actorName: displayName(event.actor),
      actorEmail: event.actor?.email ?? "",
      avatarUrl: event.actor?.avatar_url ?? null,
      action: event.action,
      verb: d.verb,
      itemLabel: d.itemLabel,
      itemHref: d.itemHref,
      createdAt: event.created_at,
    };
  });

  return (
    <div className="flex flex-col gap-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Everything your team is working on, in one place.
          </p>
        </div>
        <NewProjectDialog />
      </div>

      <ActivityTicker items={tickerItems} />

      {projectList.length === 0 ? (
        <EmptyDashboard />
      ) : (
        <>
          {favoriteProjects.length > 0 && (
            <section className="flex flex-col gap-3">
              <h2 className="text-sm font-medium text-muted-foreground">Favorites</h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {favoriteProjects.map((project) => (
                  <ProjectCard
                    key={project.id}
                    project={project}
                    members={membersByProject.get(project.id) ?? []}
                    isFavorite
                    latestActivity={latestActivityByProject.get(project.id) ?? null}
                  />
                ))}
              </div>
            </section>
          )}

          <section className="flex flex-col gap-3">
            <h2 className="text-sm font-medium text-muted-foreground">
              {favoriteProjects.length > 0 ? "All Projects" : "Projects"}
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {otherProjects.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  members={membersByProject.get(project.id) ?? []}
                  isFavorite={false}
                  latestActivity={latestActivityByProject.get(project.id) ?? null}
                />
              ))}
            </div>
          </section>
        </>
      )}

      <ArchivedProjectsSection projects={visibleArchived} />
    </div>
  );
}

function EmptyDashboard() {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed py-24 text-center">
      <p className="font-medium">No projects yet</p>
      <p className="max-w-sm text-sm text-muted-foreground">
        Create your first project to start posting updates, assigning tasks, and tracking
        progress with your team.
      </p>
    </div>
  );
}
