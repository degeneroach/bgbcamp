"use server";

import { createClient } from "@/lib/supabase/server";
import { requireCurrentUser } from "@/lib/current-user";

// The bells are client-managed (NotificationsProvider polls + Realtime), so
// these actions no longer revalidate the whole layout — that per-click
// revalidation raced with optimistic UI and made read states flip back.
export async function markNotificationRead(notificationId: string) {
  const { userId } = await requireCurrentUser();
  const supabase = await createClient();

  await supabase
    .from("notifications")
    .update({ read: true })
    .eq("id", notificationId)
    .eq("recipient_id", userId);
}

// Marks every unread notification pointing at one entity as read — used
// when the user actually views the thing (task page, board post, calendar),
// so a pile of notifications about one task clears in a single visit.
export async function markEntityNotificationsRead(target: {
  taskId?: string;
  postId?: string;
  calendar?: boolean;
}) {
  if (!target.taskId && !target.postId && !target.calendar) return;
  const { userId } = await requireCurrentUser();
  const supabase = await createClient();

  let query = supabase
    .from("notifications")
    .update({ read: true })
    .eq("recipient_id", userId)
    .eq("read", false);

  if (target.taskId) query = query.eq("task_id", target.taskId);
  else if (target.postId) query = query.eq("post_id", target.postId);
  else query = query.eq("entity_type", "calendar_event");

  await query;
}

export async function savePushSubscription(subscription: {
  endpoint: string;
  p256dh: string;
  auth: string;
}) {
  const { userId } = await requireCurrentUser();
  const supabase = await createClient();

  await supabase.from("push_subscriptions").upsert(
    {
      user_id: userId,
      endpoint: subscription.endpoint,
      p256dh: subscription.p256dh,
      auth: subscription.auth,
    },
    { onConflict: "endpoint" }
  );
}

export async function removePushSubscription(endpoint: string) {
  const { userId } = await requireCurrentUser();
  const supabase = await createClient();

  await supabase
    .from("push_subscriptions")
    .delete()
    .eq("endpoint", endpoint)
    .eq("user_id", userId);
}

export async function markAllNotificationsRead(scope: "mentions" | "boosts" = "mentions") {
  const { userId } = await requireCurrentUser();
  const supabase = await createClient();

  let query = supabase
    .from("notifications")
    .update({ read: true })
    .eq("recipient_id", userId)
    .eq("read", false);

  query = scope === "boosts" ? query.eq("entity_type", "boost") : query.neq("entity_type", "boost");

  await query;
}
