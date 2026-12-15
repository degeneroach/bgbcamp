"use client";

import { useEffect } from "react";
import { markEntityNotificationsRead } from "@/app/(app)/notifications/actions";
import { requestNotificationsSync } from "@/components/notifications-provider";

// Drop this on a page to mark the notifications it answers as read when
// it's viewed — e.g. opening a task clears every mention/comment/boost
// notification pointing at that task.
export function MarkNotificationsRead({
  taskId,
  postIdFromHash,
  calendar,
}: {
  taskId?: string;
  postIdFromHash?: boolean;
  calendar?: boolean;
}) {
  useEffect(() => {
    let postId: string | undefined;
    if (postIdFromHash) {
      const match = window.location.hash.match(/^#post-(.+)$/);
      if (!match) return;
      postId = match[1];
    }
    if (!taskId && !postId && !calendar) return;
    void markEntityNotificationsRead({ taskId, postId, calendar }).then(() => {
      requestNotificationsSync();
    });
  }, [taskId, postIdFromHash, calendar]);

  return null;
}
