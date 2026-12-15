"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createClient } from "@/lib/supabase/client";
import type { NotificationWithRelations } from "@/lib/notifications";
import {
  markAllNotificationsRead,
  markNotificationRead,
} from "@/app/(app)/notifications/actions";

// Dispatched (window event) by anything that changes notifications outside
// this provider — e.g. a page marking its own notifications read on view.
export const NOTIFICATIONS_SYNC_EVENT = "bgb:notifications-sync";

export function requestNotificationsSync() {
  window.dispatchEvent(new Event(NOTIFICATIONS_SYNC_EVENT));
}

interface NotificationsContextValue {
  notifications: NotificationWithRelations[];
  unreadCount: number;
  unreadBoostCount: number;
  markRead: (id: string) => void;
  markAllRead: (scope: "mentions" | "boosts") => void;
  refresh: () => void;
}

const NotificationsContext = createContext<NotificationsContextValue | null>(null);

export function useNotifications(): NotificationsContextValue {
  const ctx = useContext(NotificationsContext);
  if (!ctx) throw new Error("useNotifications must be used inside NotificationsProvider");
  return ctx;
}

const POLL_MS = 30_000;

export function NotificationsProvider({
  userId,
  initialNotifications,
  initialUnreadCount,
  initialUnreadBoostCount,
  children,
}: {
  userId: string;
  initialNotifications: NotificationWithRelations[];
  initialUnreadCount: number;
  initialUnreadBoostCount: number;
  children: React.ReactNode;
}) {
  const [state, setState] = useState({
    notifications: initialNotifications,
    unreadCount: initialUnreadCount,
    unreadBoostCount: initialUnreadBoostCount,
  });
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const res = await fetch("/api/notifications", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as {
          notifications?: NotificationWithRelations[];
          unreadCount?: number;
          unreadBoostCount?: number;
        };
        if (Array.isArray(data.notifications)) {
          setState({
            notifications: data.notifications,
            unreadCount: data.unreadCount ?? 0,
            unreadBoostCount: data.unreadBoostCount ?? 0,
          });
        }
      }
    } catch {
      // Offline or mid-navigation — the next poll catches up.
    } finally {
      inFlight.current = false;
    }
  }, []);

  // Poll while the tab is visible; refetch immediately on focus/return and
  // whenever something else announces a change via the sync event.
  useEffect(() => {
    const tick = () => {
      if (!document.hidden) void refresh();
    };
    const interval = setInterval(tick, POLL_MS);
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener(NOTIFICATIONS_SYNC_EVENT, tick);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener(NOTIFICATIONS_SYNC_EVENT, tick);
    };
  }, [refresh]);

  // Instant updates via Supabase Realtime. Requires the notifications table
  // in the supabase_realtime publication; until then the subscription simply
  // never fires and the polling above is the safety net.
  useEffect(() => {
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let cancelled = false;
    // The session must be loaded BEFORE subscribing: joining with the anon
    // token makes row-level security (correctly) deliver zero events.
    void supabase.auth.getSession().then(() => {
      if (cancelled) return;
      channel = supabase
        .channel(`notifications-${userId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "notifications",
            filter: `recipient_id=eq.${userId}`,
          },
          () => void refresh()
        )
        .subscribe();
    });
    return () => {
      cancelled = true;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [userId, refresh]);

  const markRead = useCallback((id: string) => {
    setState((s) => {
      const target = s.notifications.find((n) => n.id === id);
      if (!target || target.read) return s;
      const isBoost = target.entity_type === "boost";
      return {
        notifications: s.notifications.map((n) => (n.id === id ? { ...n, read: true } : n)),
        unreadCount: Math.max(0, s.unreadCount - (isBoost ? 0 : 1)),
        unreadBoostCount: Math.max(0, s.unreadBoostCount - (isBoost ? 1 : 0)),
      };
    });
    void markNotificationRead(id);
  }, []);

  const markAllRead = useCallback((scope: "mentions" | "boosts") => {
    setState((s) => ({
      notifications: s.notifications.map((n) =>
        (n.entity_type === "boost") === (scope === "boosts") ? { ...n, read: true } : n
      ),
      unreadCount: scope === "mentions" ? 0 : s.unreadCount,
      unreadBoostCount: scope === "boosts" ? 0 : s.unreadBoostCount,
    }));
    void markAllNotificationsRead(scope);
  }, []);

  const value = useMemo(
    () => ({ ...state, markRead, markAllRead, refresh }),
    [state, markRead, markAllRead, refresh]
  );

  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}
