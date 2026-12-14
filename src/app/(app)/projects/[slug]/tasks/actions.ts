"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireCurrentUser } from "@/lib/current-user";
import { projectAccessError } from "@/lib/projects";
import { logActivity } from "@/lib/activity";
import { sanitizeHtml } from "@/lib/sanitize";
import { extractMentionIds, htmlToExcerpt } from "@/lib/mentions";
import { createMentionNotifications } from "@/lib/notifications";
import { sendPushToUsers } from "@/lib/push";
import { displayName } from "@/lib/display-name";
import type { Task } from "@/types/database";

export interface ActionResult {
  ok: boolean;
  error?: string;
}

function taskPaths(projectSlug: string, taskId?: string) {
  revalidatePath(`/projects/${projectSlug}`);
  revalidatePath(`/projects/${projectSlug}/activity`);
  revalidatePath("/activity");
  revalidatePath("/people");
  if (taskId) revalidatePath(`/projects/${projectSlug}/tasks/${taskId}`);
}

type Supa = Awaited<ReturnType<typeof createClient>>;

// Permission checks resolve the entity's real project from the database;
// the client-sent projectId/projectSlug params are used for cache paths and
// labels only. Each returns an error message or null, plus the verified
// project id for activity logging.
async function taskAccess(
  supabase: Supa,
  taskId: string
): Promise<{ error: string | null; projectId: string }> {
  const { data: task } = await supabase
    .from("tasks")
    .select("project_id")
    .eq("id", taskId)
    .maybeSingle();
  if (!task) return { error: "Task not found.", projectId: "" };
  return { error: await projectAccessError(supabase, task.project_id), projectId: task.project_id };
}

async function listAccess(
  supabase: Supa,
  taskListId: string
): Promise<{ error: string | null; projectId: string }> {
  const { data: list } = await supabase
    .from("task_lists")
    .select("project_id")
    .eq("id", taskListId)
    .maybeSingle();
  if (!list) return { error: "List not found.", projectId: "" };
  return { error: await projectAccessError(supabase, list.project_id), projectId: list.project_id };
}

async function groupAccess(
  supabase: Supa,
  groupId: string
): Promise<{ error: string | null; projectId: string }> {
  const { data: group } = await supabase
    .from("task_groups")
    .select("task_list_id")
    .eq("id", groupId)
    .maybeSingle();
  if (!group) return { error: "Group not found.", projectId: "" };
  return listAccess(supabase, group.task_list_id);
}

export async function createTaskList(
  projectId: string,
  projectSlug: string,
  name: string
): Promise<ActionResult> {
  if (name.trim().length < 1) {
    return { ok: false, error: "Give the list a name." };
  }

  const { userId, organization } = await requireCurrentUser();
  const supabase = await createClient();

  const denied = await projectAccessError(supabase, projectId);
  if (denied) return { ok: false, error: denied };

  const { count } = await supabase
    .from("task_lists")
    .select("id", { count: "exact", head: true })
    .eq("project_id", projectId);

  const trimmedName = name.trim();
  const { data: list, error } = await supabase
    .from("task_lists")
    .insert({ project_id: projectId, name: trimmedName, position: count ?? 0 })
    .select()
    .single();

  if (error || !list) return { ok: false, error: error?.message ?? "Could not create list." };

  await logActivity(supabase, {
    organizationId: organization.id,
    projectId,
    actorId: userId,
    entityType: "task_list",
    entityId: list.id,
    action: "task_list.created",
    metadata: { name: trimmedName },
  });

  revalidatePath(`/projects/${projectSlug}`);
  return { ok: true };
}

export async function renameTaskList(
  taskListId: string,
  projectSlug: string,
  name: string
): Promise<ActionResult> {
  if (name.trim().length < 1) {
    return { ok: false, error: "List name can't be empty." };
  }

  const { userId, organization } = await requireCurrentUser();
  const supabase = await createClient();

  const { data: existing } = await supabase
    .from("task_lists")
    .select("name, project_id")
    .eq("id", taskListId)
    .single();

  if (!existing) return { ok: false, error: "List not found." };
  const denied = await projectAccessError(supabase, existing.project_id);
  if (denied) return { ok: false, error: denied };

  const trimmedName = name.trim();
  const { error } = await supabase
    .from("task_lists")
    .update({ name: trimmedName })
    .eq("id", taskListId);

  if (error) return { ok: false, error: error.message };

  if (existing && existing.name !== trimmedName) {
    await logActivity(supabase, {
      organizationId: organization.id,
      projectId: existing.project_id,
      actorId: userId,
      entityType: "task_list",
      entityId: taskListId,
      action: "task_list.renamed",
      metadata: { previousName: existing.name, name: trimmedName },
    });
  }

  revalidatePath(`/projects/${projectSlug}`);
  return { ok: true };
}

export async function archiveTaskList(
  taskListId: string,
  projectSlug: string
): Promise<ActionResult> {
  const supabase = await createClient();

  const { error: denied } = await listAccess(supabase, taskListId);
  if (denied) return { ok: false, error: denied };

  const { error } = await supabase
    .from("task_lists")
    .update({ archived_at: new Date().toISOString() })
    .eq("id", taskListId);

  if (error) return { ok: false, error: error.message };

  revalidatePath(`/projects/${projectSlug}`);
  revalidatePath(`/projects/${projectSlug}/settings`);
  return { ok: true };
}

export async function restoreTaskList(
  taskListId: string,
  projectSlug: string
): Promise<ActionResult> {
  const supabase = await createClient();

  const { error: denied } = await listAccess(supabase, taskListId);
  if (denied) return { ok: false, error: denied };

  const { error } = await supabase
    .from("task_lists")
    .update({ archived_at: null })
    .eq("id", taskListId);

  if (error) return { ok: false, error: error.message };

  revalidatePath(`/projects/${projectSlug}`);
  revalidatePath(`/projects/${projectSlug}/settings`);
  return { ok: true };
}

export async function reorderTaskLists(
  projectSlug: string,
  orderedListIds: string[]
): Promise<ActionResult> {
  const supabase = await createClient();

  if (orderedListIds.length === 0) return { ok: true };
  // All lists must belong to one project the caller can access.
  const { data: lists } = await supabase
    .from("task_lists")
    .select("project_id")
    .in("id", orderedListIds);
  const projectIds = [...new Set((lists ?? []).map((l) => l.project_id))];
  if (projectIds.length !== 1) {
    return { ok: false, error: "Lists must belong to a single project." };
  }
  const denied = await projectAccessError(supabase, projectIds[0]);
  if (denied) return { ok: false, error: denied };

  const results = await Promise.all(
    orderedListIds.map((id, index) =>
      supabase.from("task_lists").update({ position: index }).eq("id", id)
    )
  );

  const failed = results.find((r) => r.error);
  if (failed?.error) return { ok: false, error: failed.error.message };

  revalidatePath(`/projects/${projectSlug}`);
  return { ok: true };
}

// Persists a task drag-and-drop. Writing task_list_id and group_id
// alongside position makes the same call handle same-list reorders,
// cross-list moves, and dragging into/out of groups.
export async function reorderTasks(
  projectSlug: string,
  taskListId: string,
  orderedTasks: { id: string; groupId: string | null }[]
): Promise<ActionResult> {
  const supabase = await createClient();

  const { error: denied, projectId } = await listAccess(supabase, taskListId);
  if (denied) return { ok: false, error: denied };
  // Every task being placed must already live in the same project as the
  // target list — this call must not become a cross-project move.
  if (orderedTasks.length > 0) {
    const { data: rows } = await supabase
      .from("tasks")
      .select("id, project_id")
      .in("id", orderedTasks.map((t) => t.id));
    if (
      !rows ||
      rows.length !== orderedTasks.length ||
      rows.some((r) => r.project_id !== projectId)
    ) {
      return { ok: false, error: "Tasks must belong to the list's project." };
    }
  }

  const results = await Promise.all(
    orderedTasks.map((task, index) =>
      supabase
        .from("tasks")
        .update({ position: index, task_list_id: taskListId, group_id: task.groupId })
        .eq("id", task.id)
    )
  );

  const failed = results.find((r) => r.error);
  if (failed?.error) return { ok: false, error: failed.error.message };

  revalidatePath(`/projects/${projectSlug}`);
  return { ok: true };
}

export async function createTaskGroup(
  taskListId: string,
  projectSlug: string,
  name: string
): Promise<ActionResult> {
  if (name.trim().length < 1) return { ok: false, error: "Give the group a name." };
  await requireCurrentUser();
  const supabase = await createClient();
  const { error: denied } = await listAccess(supabase, taskListId);
  if (denied) return { ok: false, error: denied };
  const { count } = await supabase
    .from("task_groups")
    .select("id", { count: "exact", head: true })
    .eq("task_list_id", taskListId);
  const { error } = await supabase
    .from("task_groups")
    .insert({ task_list_id: taskListId, name: name.trim(), position: count ?? 0 });
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/projects/${projectSlug}`);
  return { ok: true };
}

export async function renameTaskGroup(
  groupId: string,
  projectSlug: string,
  name: string
): Promise<ActionResult> {
  if (name.trim().length < 1) return { ok: false, error: "Give the group a name." };
  await requireCurrentUser();
  const supabase = await createClient();
  const { error: denied } = await groupAccess(supabase, groupId);
  if (denied) return { ok: false, error: denied };
  const { error } = await supabase
    .from("task_groups")
    .update({ name: name.trim() })
    .eq("id", groupId);
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/projects/${projectSlug}`);
  return { ok: true };
}

// Deleting a group un-groups its tasks (FK on delete set null).
export async function deleteTaskGroup(
  groupId: string,
  projectSlug: string
): Promise<ActionResult> {
  await requireCurrentUser();
  const supabase = await createClient();
  const { error: denied } = await groupAccess(supabase, groupId);
  if (denied) return { ok: false, error: denied };
  const { error } = await supabase.from("task_groups").delete().eq("id", groupId);
  if (error) return { ok: false, error: error.message };
  revalidatePath(`/projects/${projectSlug}`);
  return { ok: true };
}

export async function createTask(
  projectId: string,
  projectSlug: string,
  taskListId: string,
  title: string
): Promise<ActionResult> {
  if (title.trim().length < 1) {
    return { ok: false, error: "Give the task a title." };
  }

  const { userId, organization } = await requireCurrentUser();
  const supabase = await createClient();

  // Derive the project from the target list — don't trust the client's
  // projectId for the row (it must match the list's real project).
  const { error: denied, projectId: listProjectId } = await listAccess(supabase, taskListId);
  if (denied) return { ok: false, error: denied };
  if (listProjectId !== projectId) {
    return { ok: false, error: "List doesn't belong to this project." };
  }

  const { count } = await supabase
    .from("tasks")
    .select("id", { count: "exact", head: true })
    .eq("task_list_id", taskListId);

  const { data: task, error } = await supabase
    .from("tasks")
    .insert({
      project_id: listProjectId,
      task_list_id: taskListId,
      title: title.trim(),
      created_by: userId,
      position: count ?? 0,
    })
    .select()
    .single();

  if (error || !task) return { ok: false, error: error?.message ?? "Could not create task." };

  await logActivity(supabase, {
    organizationId: organization.id,
    projectId,
    actorId: userId,
    entityType: "task",
    entityId: task.id,
    action: "task.created",
    metadata: { title: task.title },
  });

  taskPaths(projectSlug);
  return { ok: true };
}

export async function deleteTask(
  taskId: string,
  projectId: string,
  projectSlug: string,
  taskTitle: string
): Promise<ActionResult> {
  const { userId, organization } = await requireCurrentUser();
  const supabase = await createClient();

  const { error: denied, projectId: realProjectId } = await taskAccess(supabase, taskId);
  if (denied) return { ok: false, error: denied };


  // Comments, images, files, assignees, and boosts all cascade via FKs.
  const { error } = await supabase.from("tasks").delete().eq("id", taskId);

  if (error) return { ok: false, error: error.message };

  await logActivity(supabase, {
    organizationId: organization.id,
    projectId: realProjectId,
    actorId: userId,
    entityType: "task",
    entityId: taskId,
    action: "task.deleted",
    metadata: { title: taskTitle },
  });

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function toggleTaskCompleted(
  taskId: string,
  projectId: string,
  projectSlug: string,
  taskTitle: string,
  completed: boolean
): Promise<ActionResult> {
  const { userId, organization } = await requireCurrentUser();
  const supabase = await createClient();

  const { error: denied, projectId: realProjectId } = await taskAccess(supabase, taskId);
  if (denied) return { ok: false, error: denied };


  const { error } = await supabase
    .from("tasks")
    .update({ completed_at: completed ? new Date().toISOString() : null })
    .eq("id", taskId);

  if (error) return { ok: false, error: error.message };

  await logActivity(supabase, {
    organizationId: organization.id,
    projectId: realProjectId,
    actorId: userId,
    entityType: "task",
    entityId: taskId,
    action: completed ? "task.completed" : "task.reopened",
    metadata: { title: taskTitle },
  });

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export interface UpdateTaskInput {
  title?: string;
  descriptionHtml?: string;
  dueDate?: string | null;
}

export async function updateTask(
  taskId: string,
  projectId: string,
  projectSlug: string,
  input: UpdateTaskInput
): Promise<ActionResult> {
  const { userId, profile, organization } = await requireCurrentUser();
  const supabase = await createClient();

  const { data: existing } = await supabase.from("tasks").select("*").eq("id", taskId).single();

  if (!existing) return { ok: false, error: "Task not found." };
  const denied = await projectAccessError(supabase, existing.project_id);
  if (denied) return { ok: false, error: denied };
  // Trust the task's own project, not the client-sent one.
  const realProjectId = existing.project_id;

  const update: Partial<Task> = {};
  if (input.title !== undefined) update.title = input.title.trim();
  if (input.descriptionHtml !== undefined) update.description_html = sanitizeHtml(input.descriptionHtml);
  if (input.dueDate !== undefined) update.due_date = input.dueDate;

  const { error } = await supabase.from("tasks").update(update).eq("id", taskId);
  if (error) return { ok: false, error: error.message };

  const title = input.title?.trim() || existing.title;

  // Notify teammates newly @mentioned in the description (not ones that were
  // already there before this edit, so re-saving doesn't re-ping everyone).
  if (update.description_html !== undefined) {
    const previousMentions = new Set(extractMentionIds(existing.description_html ?? ""));
    const newMentions = extractMentionIds(update.description_html).filter(
      (id) => !previousMentions.has(id)
    );
    if (newMentions.length > 0) {
      const mentionRecipients = await createMentionNotifications(supabase, {
        organizationId: organization.id,
        projectId: realProjectId,
        actorId: userId,
        mentionedUserIds: newMentions,
        entityType: "task",
        entityId: taskId,
        taskId,
        bodyHtml: update.description_html,
      });
      await sendPushToUsers(mentionRecipients, {
        title: `${displayName(profile)} mentioned you`,
        body: title,
        url: `/projects/${projectSlug}/tasks/${taskId}`,
        tag: `task-desc-${taskId}`,
      });
    }
  }

  // Title/description edits show in the activity feeds — but only when the
  // content actually changed, so re-saving untouched text stays silent.
  const titleChanged = input.title !== undefined && input.title.trim() !== existing.title;
  const descriptionChanged =
    update.description_html !== undefined &&
    update.description_html !== (existing.description_html ?? "");
  if (titleChanged || descriptionChanged) {
    await logActivity(supabase, {
      organizationId: organization.id,
      projectId: realProjectId,
      actorId: userId,
      entityType: "task",
      entityId: taskId,
      action: "task.edited",
      metadata: {
        title,
        changed:
          titleChanged && descriptionChanged
            ? "both"
            : titleChanged
              ? "title"
              : "description",
        ...(titleChanged ? { previousTitle: existing.title } : {}),
      },
    });
  }

  if (input.dueDate !== undefined && input.dueDate !== existing.due_date) {
    await logActivity(supabase, {
      organizationId: organization.id,
      projectId: realProjectId,
      actorId: userId,
      entityType: "task",
      entityId: taskId,
      action: "task.due_date_changed",
      metadata: { title, dueDate: input.dueDate },
    });
  }

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function addTaskAssignee(
  taskId: string,
  projectId: string,
  projectSlug: string,
  taskTitle: string,
  userId: string
): Promise<ActionResult> {
  const { userId: actorId, organization } = await requireCurrentUser();
  const supabase = await createClient();

  const { error: denied, projectId: realProjectId } = await taskAccess(supabase, taskId);
  if (denied) return { ok: false, error: denied };

  const { error } = await supabase
    .from("task_assignees")
    .upsert({ task_id: taskId, user_id: userId }, { onConflict: "task_id,user_id" });

  if (error) return { ok: false, error: error.message };

  const { data: assignee } = await supabase
    .from("profiles")
    .select("full_name, email")
    .eq("id", userId)
    .single();

  await logActivity(supabase, {
    organizationId: organization.id,
    projectId: realProjectId,
    actorId,
    entityType: "task",
    entityId: taskId,
    action: "task.assigned",
    metadata: { title: taskTitle, assigneeName: displayName(assignee) },
  });

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function removeTaskAssignee(
  taskId: string,
  projectSlug: string,
  userId: string
): Promise<ActionResult> {
  const supabase = await createClient();

  const { error: denied } = await taskAccess(supabase, taskId);
  if (denied) return { ok: false, error: denied };

  const { error } = await supabase
    .from("task_assignees")
    .delete()
    .eq("task_id", taskId)
    .eq("user_id", userId);

  if (error) return { ok: false, error: error.message };

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function createTaskComment(
  taskId: string,
  projectId: string,
  projectSlug: string,
  taskTitle: string,
  bodyHtml: string
): Promise<ActionResult> {
  const cleaned = sanitizeHtml(bodyHtml);
  if (htmlToExcerpt(cleaned).length < 1) return { ok: false, error: "Comment can't be empty." };

  const { userId, profile, organization } = await requireCurrentUser();
  const supabase = await createClient();

  const { error: denied, projectId: realProjectId } = await taskAccess(supabase, taskId);
  if (denied) return { ok: false, error: denied };

  const { data: comment, error } = await supabase
    .from("task_comments")
    .insert({ task_id: taskId, author_id: userId, body: cleaned })
    .select()
    .single();

  if (error || !comment) return { ok: false, error: error?.message ?? "Could not add comment." };

  await logActivity(supabase, {
    organizationId: organization.id,
    projectId: realProjectId,
    actorId: userId,
    entityType: "task_comment",
    entityId: taskId,
    action: "task_comment.created",
    metadata: { taskTitle, commentId: comment.id, bodyPreview: htmlToExcerpt(cleaned) },
  });

  const mentionRecipients = await createMentionNotifications(supabase, {
    organizationId: organization.id,
    projectId: realProjectId,
    actorId: userId,
    mentionedUserIds: extractMentionIds(cleaned),
    entityType: "task_comment",
    entityId: comment.id,
    taskId,
    bodyHtml: cleaned,
  });

  await sendPushToUsers(mentionRecipients, {
    title: `${displayName(profile)} mentioned you`,
    body: `${taskTitle} — ${htmlToExcerpt(cleaned)}`,
    url: `/projects/${projectSlug}/tasks/${taskId}`,
    tag: `comment-${comment.id}`,
  });

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function updateTaskComment(
  commentId: string,
  projectSlug: string,
  taskId: string,
  bodyHtml: string
): Promise<ActionResult> {
  const cleaned = sanitizeHtml(bodyHtml);
  if (htmlToExcerpt(cleaned).length < 1) return { ok: false, error: "Comment can't be empty." };

  const { userId } = await requireCurrentUser();
  const supabase = await createClient();

  const { error } = await supabase
    .from("task_comments")
    .update({ body: cleaned })
    .eq("id", commentId)
    .eq("author_id", userId);

  if (error) return { ok: false, error: error.message };

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function deleteTaskComment(
  commentId: string,
  projectSlug: string,
  taskId: string
): Promise<ActionResult> {
  const { userId } = await requireCurrentUser();
  const supabase = await createClient();

  const { error } = await supabase
    .from("task_comments")
    .delete()
    .eq("id", commentId)
    .eq("author_id", userId);

  if (error) return { ok: false, error: error.message };

  // Best-effort cleanup of boosts on the deleted comment. RLS only lets us
  // remove our own; others' rows are orphaned but never rendered again.
  await supabase.from("boosts").delete().eq("entity_type", "task_comment").eq("entity_id", commentId);

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function recordTaskImage(
  taskId: string,
  projectId: string,
  projectSlug: string,
  taskTitle: string,
  storagePath: string,
  url: string
): Promise<ActionResult> {
  const { userId, organization } = await requireCurrentUser();
  const supabase = await createClient();

  const { error: denied, projectId: realProjectId } = await taskAccess(supabase, taskId);
  if (denied) return { ok: false, error: denied };
  // The URL is rendered in <img src> and the lightbox — only https, and the
  // storage path must be a plain relative object key.
  if (!/^https:\/\//i.test(url)) return { ok: false, error: "Invalid image URL." };
  if (storagePath.includes("..") || storagePath.startsWith("/")) {
    return { ok: false, error: "Invalid storage path." };
  }

  const { error } = await supabase.from("task_images").insert({
    task_id: taskId,
    storage_path: storagePath,
    url,
    uploaded_by: userId,
  });

  if (error) return { ok: false, error: error.message };

  await logActivity(supabase, {
    organizationId: organization.id,
    projectId: realProjectId,
    actorId: userId,
    entityType: "task_image",
    entityId: taskId,
    action: "task.image_added",
    metadata: { title: taskTitle, imageUrl: url },
  });

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function deleteTaskImage(
  imageId: string,
  storagePath: string,
  projectSlug: string,
  taskId: string
): Promise<ActionResult> {
  await requireCurrentUser();
  const supabase = await createClient();
  // Delete the row FIRST under RLS (uploader-or-admin) and use ITS stored
  // path — never the client-sent one, which could name any object in the
  // bucket. Only a successful row delete authorizes removing the object.
  const { data: removed, error } = await supabase
    .from("task_images")
    .delete()
    .eq("id", imageId)
    .select("storage_path");
  if (error) return { ok: false, error: error.message };
  if (!removed || removed.length === 0) {
    return { ok: false, error: "Image not found, or not yours to delete." };
  }
  void storagePath;
  await supabase.storage.from("task-images").remove(removed.map((r) => r.storage_path));
  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function recordTaskFile(
  taskId: string,
  projectId: string,
  projectSlug: string,
  taskTitle: string,
  file: { storagePath: string; url: string; name: string; mimeType: string; sizeBytes: number }
): Promise<ActionResult> {
  const { userId, organization } = await requireCurrentUser();
  const supabase = await createClient();

  const { error: denied, projectId: realProjectId } = await taskAccess(supabase, taskId);
  if (denied) return { ok: false, error: denied };
  // The URL lands in links, <video src>, and the PDF preview iframe — only
  // https may pass, and the storage path must stay a relative object key.
  if (!/^https:\/\//i.test(file.url)) return { ok: false, error: "Invalid file URL." };
  if (file.storagePath.includes("..") || file.storagePath.startsWith("/")) {
    return { ok: false, error: "Invalid storage path." };
  }

  const { error } = await supabase.from("task_files").insert({
    task_id: taskId,
    storage_path: file.storagePath,
    url: file.url,
    name: file.name,
    mime_type: file.mimeType,
    size_bytes: file.sizeBytes,
    uploaded_by: userId,
  });

  if (error) return { ok: false, error: error.message };

  await logActivity(supabase, {
    organizationId: organization.id,
    projectId: realProjectId,
    actorId: userId,
    entityType: "task",
    entityId: taskId,
    action: "task.file_added",
    metadata: { title: taskTitle, fileName: file.name, fileUrl: file.url },
  });

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function setBoost(
  projectId: string,
  projectSlug: string,
  taskId: string,
  taskTitle: string,
  entityType: "task" | "task_comment",
  entityId: string,
  emoji: string
): Promise<ActionResult> {
  const { userId, profile, organization } = await requireCurrentUser();
  const supabase = await createClient();

  const { error: denied, projectId: realProjectId } = await taskAccess(supabase, taskId);
  if (denied) return { ok: false, error: denied };

  const { error } = await supabase.from("boosts").upsert(
    {
      organization_id: organization.id,
      project_id: realProjectId,
      task_id: taskId,
      entity_type: entityType,
      entity_id: entityId,
      author_id: userId,
      emoji,
    },
    { onConflict: "entity_type,entity_id,author_id" }
  );

  if (error) return { ok: false, error: error.message };

  // Task boosts notify the assignees (or the creator when unassigned);
  // comment boosts notify the comment's author.
  let recipients: string[] = [];
  if (entityType === "task") {
    const { data: assignees } = await supabase
      .from("task_assignees")
      .select("user_id")
      .eq("task_id", taskId);
    recipients = (assignees ?? []).map((a) => a.user_id);
    if (recipients.length === 0) {
      const { data: task } = await supabase
        .from("tasks")
        .select("created_by")
        .eq("id", taskId)
        .single();
      if (task?.created_by) recipients = [task.created_by];
    }
  } else {
    const { data: comment } = await supabase
      .from("task_comments")
      .select("author_id")
      .eq("id", entityId)
      .single();
    if (comment?.author_id) recipients = [comment.author_id];
  }

  recipients = Array.from(new Set(recipients)).filter((id) => id !== userId);
  if (recipients.length > 0) {
    await supabase.from("notifications").insert(
      recipients.map((recipientId) => ({
        organization_id: organization.id,
        recipient_id: recipientId,
        actor_id: userId,
        project_id: realProjectId,
        entity_type: "boost" as const,
        entity_id: entityId,
        task_id: taskId,
        excerpt: `${emoji}  “${taskTitle}”`,
      }))
    );

    await sendPushToUsers(recipients, {
      title: `${displayName(profile)} boosted you ${emoji}`,
      body: taskTitle,
      url: `/projects/${projectSlug}/tasks/${taskId}`,
      tag: `boost-${entityId}`,
    });
  }

  await logActivity(supabase, {
    organizationId: organization.id,
    projectId: realProjectId,
    actorId: userId,
    entityType: "task",
    entityId: taskId,
    action: entityType === "task" ? "task.boosted" : "task_comment.boosted",
    metadata: { title: taskTitle, emoji },
  });

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function removeBoost(
  entityType: "task" | "task_comment",
  entityId: string,
  projectSlug: string,
  taskId: string
): Promise<ActionResult> {
  const { userId } = await requireCurrentUser();
  const supabase = await createClient();

  const { error } = await supabase
    .from("boosts")
    .delete()
    .eq("entity_type", entityType)
    .eq("entity_id", entityId)
    .eq("author_id", userId);

  if (error) return { ok: false, error: error.message };

  taskPaths(projectSlug, taskId);
  return { ok: true };
}

export async function deleteTaskFile(
  fileId: string,
  storagePath: string,
  projectSlug: string,
  taskId: string
): Promise<ActionResult> {
  await requireCurrentUser();
  const supabase = await createClient();
  // Row first, storage second, using the row's own path — see deleteTaskImage.
  const { data: removed, error } = await supabase
    .from("task_files")
    .delete()
    .eq("id", fileId)
    .select("storage_path");
  if (error) return { ok: false, error: error.message };
  if (!removed || removed.length === 0) {
    return { ok: false, error: "File not found, or not yours to delete." };
  }
  void storagePath;
  await supabase.storage.from("attachments").remove(removed.map((r) => r.storage_path));
  taskPaths(projectSlug, taskId);
  return { ok: true };
}
