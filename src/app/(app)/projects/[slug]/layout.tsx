import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { requireCurrentUser } from "@/lib/current-user";
import { createClient } from "@/lib/supabase/server";
import { getProjectBySlug, getProjectMembers } from "@/lib/projects";
import { UserAvatar } from "@/components/user-avatar";
import { NotificationToggle } from "@/components/notification-toggle";
import { FavoriteToggle } from "@/components/favorite-toggle";
import { ProjectSettingsMenu } from "@/components/project-settings-menu";
import { ProjectTabs } from "@/components/project-tabs";
import { ProjectHeaderSwitcher } from "@/components/project-header-switcher";
import { RichTextContent } from "@/components/rich-text-editor";
import { NewTaskListForm } from "@/components/new-task-list-form";
import { RecurringTasksManager } from "@/components/recurring-tasks-manager";
import type { RecurringTask } from "@/types/database";

export default async function ProjectLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { userId, organization } = await requireCurrentUser();
  const supabase = await createClient();

  const project = await getProjectBySlug(supabase, organization.id, slug);

  const [members, { data: favoriteRow }, { data: taskLists }, { data: recurring }] =
    await Promise.all([
      getProjectMembers(supabase, project.id),
      supabase
        .from("project_favorites")
        .select("project_id")
        .eq("user_id", userId)
        .eq("project_id", project.id)
        .maybeSingle(),
      supabase
        .from("task_lists")
        .select("id, name")
        .eq("project_id", project.id)
        .is("archived_at", null)
        .order("position", { ascending: true }),
      supabase
        .from("recurring_tasks")
        .select("*")
        .eq("project_id", project.id)
        .order("created_at", { ascending: true }),
    ]);

  const currentMembership = members.find((m) => m.user_id === userId);

  function logoTile(sizeClasses: string, textClass: string) {
    return project.logo_url ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={project.logo_url}
        alt={`${project.name} logo`}
        className={`${sizeClasses} rounded-xl border object-cover`}
      />
    ) : (
      <span
        className={`flex ${sizeClasses} items-center justify-center rounded-xl font-semibold text-white ${textClass}`}
        style={{ backgroundColor: project.color }}
      >
        {project.name.slice(0, 1).toUpperCase()}
      </span>
    );
  }

  const baseControls = (
    <>
      <FavoriteToggle projectId={project.id} initialFavorited={Boolean(favoriteRow)} />
      <NotificationToggle
        projectId={project.id}
        projectSlug={slug}
        initialEnabled={currentMembership?.notifications_enabled ?? true}
      />
    </>
  );

  const controls = (
    <div className="flex items-center gap-1.5">
      {baseControls}
      <ProjectSettingsMenu projectId={project.id} projectSlug={slug} />
    </div>
  );

  // Task view: no project-level settings/archive menu — too easy to archive
  // the whole project while focused on one task.
  const compactControls = <div className="flex items-center gap-1.5">{baseControls}</div>;

  const fullHeader = (
    <div className="flex flex-col gap-3">
      {/* Stacks on phones so avatars/controls never overlap the name. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="flex items-start gap-3.5">
          <Link href={`/projects/${slug}`} className="mt-1 shrink-0">
            {logoTile("h-14 w-14", "text-lg")}
          </Link>
          <div className="flex flex-col gap-1">
            <Link href={`/projects/${slug}`} className="w-fit">
              <h1 className="text-2xl font-semibold tracking-tight hover:underline">
                {project.name}
              </h1>
            </Link>
            {project.description && (
              <RichTextContent
                html={project.description}
                className="text-sm text-muted-foreground [&_img]:max-w-xs"
              />
            )}
          </div>
        </div>
        <div className="flex items-center justify-between gap-3 sm:justify-start">
          <div className="flex -space-x-2">
            {members.slice(0, 6).map((m) => (
              <UserAvatar
                key={m.id}
                name={m.profiles.full_name}
                email={m.profiles.email}
                avatarUrl={m.profiles.avatar_url}
                className="h-7 w-7 border-2 border-background"
              />
            ))}
          </div>
          {controls}
        </div>
      </div>
      <ProjectTabs
        slug={slug}
        action={
          <div className="flex items-center gap-2">
            <RecurringTasksManager
              projectId={project.id}
              projectSlug={slug}
              templates={(recurring ?? []) as RecurringTask[]}
              lists={taskLists ?? []}
              members={members.map((m) => m.profiles)}
            />
            <NewTaskListForm projectId={project.id} projectSlug={slug} />
          </div>
        }
      />
    </div>
  );

  // Task detail pages: one slim row, no tabs — just a back button (what
  // people reach for) and the project name.
  const compactHeader = (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <Link
          href={`/projects/${slug}`}
          aria-label="Back to tasks"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft className="h-4.5 w-4.5" />
        </Link>
        <Link href={`/projects/${slug}`} className="flex min-w-0 items-center gap-2">
          {logoTile("h-7 w-7 shrink-0", "text-xs")}
          <span className="truncate text-base font-semibold tracking-tight hover:underline">
            {project.name}
          </span>
        </Link>
      </div>
      {compactControls}
    </div>
  );

  return (
    <div className="flex flex-col gap-6">
      <ProjectHeaderSwitcher full={fullHeader} compact={compactHeader} />
      {children}
    </div>
  );
}
