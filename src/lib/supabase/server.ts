import { cache } from "react";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { Database } from "@/types/database";

// cache() makes this a per-request singleton: layout, page, and libs all
// get the SAME client instance, which lets React-cached helpers that take
// the client as an argument (getProjectBySlug, accessibleProjectIds)
// deduplicate their queries across layout and page renders.
export const createClient = cache(async () => {
  const cookieStore = await cookies();

  return createServerClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {
            // setAll is called from a Server Component during render, where
            // cookie writes are ignored because middleware refreshes the
            // session on every request.
          }
        },
      },
    }
  );
});
