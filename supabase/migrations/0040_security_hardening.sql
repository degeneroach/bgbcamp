-- ============================================================================
-- 0040: Security hardening — PREPARED BY THE 2026-12-14 AUDIT, NOT YET RUN.
--
-- ⚠ DO NOT RUN until Mitch approves. This is the database half of the audit
-- fixes: the app code on the audit/bugfix-pass branch already enforces the
-- same rules server-side, but the anon key ships to every browser, so RLS is
-- the only real lock against someone calling the database directly.
--
-- What it does, in order:
--   1. Project privacy at the database level: members can only touch
--      task-family rows of projects they're on (owners/admins see all) —
--      matching the app's existing access rule.
--   2. Stops anonymous listing/downloading of the storage buckets via the
--      API (direct URLs keep working for the app).
--   3. Authorship can no longer be forged (author/actor/uploader must be
--      the signed-in user).
--   4. Admins can no longer promote themselves to owner.
--   5. Strangers can no longer read staff profiles or create junk orgs.
--
-- Safe to run once in the Supabase SQL editor. Running it twice is also
-- safe (drop policy if exists + create or replace).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function is_project_member(proj_id uuid)
returns boolean
language sql
security definer set search_path = public
stable
as $$
  select exists (
    select 1 from project_members
    where project_id = proj_id and user_id = auth.uid()
  );
$$;

-- A member may touch a project's rows when they're on it; owners/admins
-- always may. This is the app's access rule (lib/projects.ts) in SQL.
create or replace function can_access_project(proj_id uuid)
returns boolean
language sql
security definer set search_path = public
stable
as $$
  select is_org_admin(project_org(proj_id))
      or (is_org_member(project_org(proj_id)) and is_project_member(proj_id));
$$;

-- ---------------------------------------------------------------------------
-- 1. Project-scoped access for the task family
-- ---------------------------------------------------------------------------
-- tasks
drop policy if exists "org members can view tasks" on tasks;
drop policy if exists "org members can create tasks" on tasks;
drop policy if exists "org members can update tasks" on tasks;
drop policy if exists "org members can delete tasks" on tasks;
create policy "project members can view tasks"
  on tasks for select to authenticated using (can_access_project(project_id));
create policy "project members can create tasks"
  on tasks for insert to authenticated
  with check (can_access_project(project_id) and created_by = auth.uid());
create policy "project members can update tasks"
  on tasks for update to authenticated
  using (can_access_project(project_id)) with check (can_access_project(project_id));
create policy "project members can delete tasks"
  on tasks for delete to authenticated using (can_access_project(project_id));

-- task_lists
drop policy if exists "org members can view task lists" on task_lists;
drop policy if exists "org members can manage task lists" on task_lists;
drop policy if exists "org members can update task lists" on task_lists;
drop policy if exists "org members can delete task lists" on task_lists;
create policy "project members can view task lists"
  on task_lists for select to authenticated using (can_access_project(project_id));
create policy "project members can create task lists"
  on task_lists for insert to authenticated with check (can_access_project(project_id));
create policy "project members can update task lists"
  on task_lists for update to authenticated
  using (can_access_project(project_id)) with check (can_access_project(project_id));
create policy "project members can delete task lists"
  on task_lists for delete to authenticated using (can_access_project(project_id));

-- task_groups (scoped via their list)
drop policy if exists "org members can view task groups" on task_groups;
drop policy if exists "org members can create task groups" on task_groups;
drop policy if exists "org members can update task groups" on task_groups;
drop policy if exists "org members can delete task groups" on task_groups;
create policy "project members can view task groups"
  on task_groups for select to authenticated
  using (can_access_project((select project_id from task_lists where id = task_list_id)));
create policy "project members can create task groups"
  on task_groups for insert to authenticated
  with check (can_access_project((select project_id from task_lists where id = task_list_id)));
create policy "project members can update task groups"
  on task_groups for update to authenticated
  using (can_access_project((select project_id from task_lists where id = task_list_id)));
create policy "project members can delete task groups"
  on task_groups for delete to authenticated
  using (can_access_project((select project_id from task_lists where id = task_list_id)));

-- task_comments (scoped via their task; edits/deletes stay author-only)
drop policy if exists "org members can view task comments" on task_comments;
drop policy if exists "org members can create task comments" on task_comments;
create policy "project members can view task comments"
  on task_comments for select to authenticated
  using (can_access_project((select project_id from tasks where id = task_id)));
create policy "project members can create their own task comments"
  on task_comments for insert to authenticated
  with check (
    can_access_project((select project_id from tasks where id = task_id))
    and author_id = auth.uid()
  );

-- task_assignees
drop policy if exists "org members can view task assignees" on task_assignees;
drop policy if exists "org members can assign tasks" on task_assignees;
drop policy if exists "org members can unassign tasks" on task_assignees;
create policy "project members can view task assignees"
  on task_assignees for select to authenticated
  using (can_access_project((select project_id from tasks where id = task_id)));
create policy "project members can assign tasks"
  on task_assignees for insert to authenticated
  with check (can_access_project((select project_id from tasks where id = task_id)));
create policy "project members can unassign tasks"
  on task_assignees for delete to authenticated
  using (can_access_project((select project_id from tasks where id = task_id)));

-- task_images (uploader-or-admin delete policy from 0001 stays)
drop policy if exists "org members can view task images" on task_images;
drop policy if exists "org members can add task images" on task_images;
create policy "project members can view task images"
  on task_images for select to authenticated
  using (can_access_project((select project_id from tasks where id = task_id)));
create policy "project members can add their own task images"
  on task_images for insert to authenticated
  with check (
    can_access_project((select project_id from tasks where id = task_id))
    and uploaded_by = auth.uid()
  );

-- task_files (uploader-or-admin delete policy from 0009 stays)
drop policy if exists "org members can view task files" on task_files;
drop policy if exists "org members can add task files" on task_files;
create policy "project members can view task files"
  on task_files for select to authenticated
  using (can_access_project((select project_id from tasks where id = task_id)));
create policy "project members can add their own task files"
  on task_files for insert to authenticated
  with check (
    can_access_project((select project_id from tasks where id = task_id))
    and uploaded_by = auth.uid()
  );

-- recurring_tasks: parents must line up (org ↔ project ↔ list) and the
-- caller must be on the project — the cron materializes these with the
-- service role, so bad parents would become real tasks elsewhere.
drop policy if exists "org members can view recurring tasks" on recurring_tasks;
drop policy if exists "org members can create recurring tasks" on recurring_tasks;
drop policy if exists "org members can update recurring tasks" on recurring_tasks;
drop policy if exists "org members can delete recurring tasks" on recurring_tasks;
create policy "project members can view recurring tasks"
  on recurring_tasks for select to authenticated using (can_access_project(project_id));
create policy "project members can create recurring tasks"
  on recurring_tasks for insert to authenticated
  with check (
    can_access_project(project_id)
    and project_org(project_id) = organization_id
    and exists (select 1 from task_lists
                where id = task_list_id and project_id = recurring_tasks.project_id)
    and created_by = auth.uid()
  );
create policy "project members can update recurring tasks"
  on recurring_tasks for update to authenticated
  using (can_access_project(project_id))
  with check (
    can_access_project(project_id)
    and project_org(project_id) = organization_id
    and exists (select 1 from task_lists
                where id = task_list_id and project_id = recurring_tasks.project_id)
  );
create policy "project members can delete recurring tasks"
  on recurring_tasks for delete to authenticated using (can_access_project(project_id));

-- boosts: keep author-only writes, add the missing org/project integrity.
drop policy if exists "org members can view boosts" on boosts;
drop policy if exists "org members can add their own boosts" on boosts;
drop policy if exists "authors can update their own boosts" on boosts;
create policy "project members can view boosts"
  on boosts for select to authenticated
  using (is_org_member(organization_id)
         and (project_id is null or can_access_project(project_id)));
create policy "project members can add their own boosts"
  on boosts for insert to authenticated
  with check (
    author_id = auth.uid()
    and is_org_member(organization_id)
    and (project_id is null or
         (can_access_project(project_id) and project_org(project_id) = organization_id))
  );
create policy "authors can update their own boosts"
  on boosts for update to authenticated
  using (author_id = auth.uid())
  with check (
    author_id = auth.uid()
    and is_org_member(organization_id)
    and (project_id is null or project_org(project_id) = organization_id)
  );

-- activity_events: project events only visible to people on the project;
-- org-wide events (project_id null, e.g. message board) stay org-visible.
-- Inserts can no longer impersonate another actor.
drop policy if exists "org members can view activity" on activity_events;
drop policy if exists "org members can log activity" on activity_events;
create policy "members can view accessible activity"
  on activity_events for select to authenticated
  using (
    is_org_member(organization_id)
    and (project_id is null or can_access_project(project_id))
  );
create policy "members can log their own activity"
  on activity_events for insert to authenticated
  with check (
    is_org_member(organization_id)
    and actor_id = auth.uid()
    and (project_id is null or project_org(project_id) = organization_id)
  );

-- project_members: managing membership needs access to that project
-- (or org admin) — previously ANY org member could add/remove anyone.
drop policy if exists "org members can manage project members" on project_members;
drop policy if exists "org members can update project members" on project_members;
drop policy if exists "org members can remove project members" on project_members;
create policy "project members can manage project members"
  on project_members for insert to authenticated with check (can_access_project(project_id));
create policy "project members can update project members"
  on project_members for update to authenticated
  using (can_access_project(project_id)) with check (can_access_project(project_id));
create policy "project members can remove project members"
  on project_members for delete to authenticated using (can_access_project(project_id));

-- ---------------------------------------------------------------------------
-- 2. Storage: stop anonymous API listing/downloading
-- ---------------------------------------------------------------------------
-- The buckets stay public=true, so the direct file URLs the app renders keep
-- working. Dropping the SELECT policies closes the Storage *API* (list,
-- search, signed-list) to the public and to the anon key.
drop policy if exists "public read access to task images" on storage.objects;
drop policy if exists "public read access to attachments" on storage.objects;
drop policy if exists "public read access to avatars" on storage.objects;
drop policy if exists "public read access to golf town artwork" on storage.objects;

-- Authenticated org members can still use the API where the app needs it.
create policy "authenticated read of app buckets"
  on storage.objects for select to authenticated
  using (bucket_id in ('task-images', 'attachments', 'avatars', 'golf-town-artwork'));

-- ---------------------------------------------------------------------------
-- 3. Authorship can't be forged
-- ---------------------------------------------------------------------------
drop policy if exists "org members can create posts" on posts;
create policy "org members can create their own posts"
  on posts for insert to authenticated
  with check (is_org_member(organization_id) and author_id = auth.uid());

drop policy if exists "org members can create post comments" on post_comments;
create policy "org members can create their own post comments"
  on post_comments for insert to authenticated
  with check (
    is_org_member((select organization_id from posts where posts.id = post_id))
    and author_id = auth.uid()
  );

drop policy if exists "org members can create notifications" on notifications;
create policy "members can create honest notifications"
  on notifications for insert to authenticated
  with check (
    is_org_member(organization_id)
    and actor_id = auth.uid()
    and exists (select 1 from organization_members
                where organization_id = notifications.organization_id
                  and user_id = notifications.recipient_id)
  );

-- ---------------------------------------------------------------------------
-- 4. Admins can't self-promote to owner (or demote the owner)
-- ---------------------------------------------------------------------------
create or replace function is_org_owner(org_id uuid)
returns boolean
language sql
security definer set search_path = public
stable
as $$
  select exists (
    select 1 from organization_members
    where organization_id = org_id and user_id = auth.uid() and role = 'owner'
  );
$$;

drop policy if exists "org admins can update membership" on organization_members;
create policy "owners can update any membership"
  on organization_members for update to authenticated
  using (is_org_owner(organization_id)) with check (is_org_owner(organization_id));
create policy "admins can update non-owner membership"
  on organization_members for update to authenticated
  using (is_org_admin(organization_id) and role <> 'owner')
  with check (is_org_admin(organization_id) and role <> 'owner');

drop policy if exists "org admins can remove membership" on organization_members;
create policy "admins can remove non-owner membership"
  on organization_members for delete to authenticated
  using (is_org_admin(organization_id) and (role <> 'owner' or is_org_owner(organization_id)));

-- ---------------------------------------------------------------------------
-- 5. Strangers (self-signed-up accounts) get nothing
-- ---------------------------------------------------------------------------
-- Profiles: only visible to people who share an organization with you.
drop policy if exists "profiles are readable by authenticated users" on profiles;
create policy "profiles readable by org co-members"
  on profiles for select to authenticated
  using (
    id = auth.uid()
    or exists (
      select 1
      from organization_members me
      join organization_members them on them.organization_id = me.organization_id
      where me.user_id = auth.uid() and them.user_id = profiles.id
    )
  );

-- Org creation is invite-driven in practice (the onboarding flow couldn't
-- even complete: the membership insert it needs is admin-gated). Close it.
drop policy if exists "authenticated users can create organizations" on organizations;
