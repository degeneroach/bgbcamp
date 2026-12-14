"use server";

import { createClient } from "@/lib/supabase/server";

export interface SendMagicLinkResult {
  ok: boolean;
  error?: string;
}

export async function sendMagicLink(
  email: string,
  next: string
): Promise<SendMagicLinkResult> {
  if (!email || !email.includes("@")) {
    return { ok: false, error: "Enter a valid email address." };
  }

  try {
    const supabase = await createClient();
    const redirectTo = `${process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"}/auth/callback?next=${encodeURIComponent(next)}`;

    const { error } = await supabase.auth.signInWithOtp({
      email,
      // Sign-in only — never create an account. New teammates are invited
      // from People → Invite, which provisions the user with the service
      // role; without this, anyone on the internet could mint an account
      // (and an organization) in the production database.
      options: { emailRedirectTo: redirectTo, shouldCreateUser: false },
    });

    if (error) {
      return { ok: false, error: error.message };
    }

    return { ok: true };
  } catch (error) {
    // Surface the real cause (e.g. a misconfigured Supabase URL/key) instead
    // of letting it throw uncaught, which shows the client a generic
    // "This page couldn't load" with no diagnostic information.
    console.error("sendMagicLink failed", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return { ok: false, error: `Could not reach Supabase: ${message}` };
  }
}
