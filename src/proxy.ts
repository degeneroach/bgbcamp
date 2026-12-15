import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// /golftown has its own cookie gate (see lib/golftown-auth) — it is public
// as far as the Supabase session check is concerned.
const PUBLIC_PATHS = ["/login", "/auth/callback", "/golftown"];

// Reads the Supabase session cookie and reports whether its access token is
// still comfortably valid (>5 min left) — WITHOUT a network call. The check
// only short-circuits this proxy's routing decision: every page and server
// action still runs its own authoritative supabase.auth.getUser(), and RLS
// guards the data itself, so a forged cookie gets past nothing but the
// redirect and lands on the page's own auth check.
function sessionLooksFresh(request: NextRequest): boolean {
  const ref = process.env.NEXT_PUBLIC_SUPABASE_URL?.match(/^https:\/\/([^.]+)\./)?.[1];
  if (!ref) return false;
  const base = `sb-${ref}-auth-token`;
  let raw = request.cookies.get(base)?.value;
  if (!raw) {
    // Large sessions are chunked across numbered cookies.
    const parts: string[] = [];
    for (let i = 0; ; i++) {
      const chunk = request.cookies.get(`${base}.${i}`)?.value;
      if (!chunk) break;
      parts.push(chunk);
    }
    if (parts.length === 0) return false;
    raw = parts.join("");
  }
  try {
    const decoded = decodeURIComponent(raw);
    let json = decoded;
    if (decoded.startsWith("base64-")) {
      const b64 = decoded.slice(7).replace(/-/g, "+").replace(/_/g, "/");
      json = atob(b64.padEnd(b64.length + ((4 - (b64.length % 4)) % 4), "="));
    }
    const session = JSON.parse(json) as { expires_at?: number };
    return (
      typeof session.expires_at === "number" &&
      session.expires_at - Math.floor(Date.now() / 1000) > 300
    );
  } catch {
    return false;
  }
}

export async function proxy(request: NextRequest) {
  // Vercel Cron requests carry no browser session, so the login redirect
  // below was keeping /api/cron/* from ever running. The cron handlers do
  // their own CRON_SECRET check and fail closed without it.
  if (request.nextUrl.pathname.startsWith("/api/cron/")) {
    return NextResponse.next();
  }

  // Next.js prefetches every visible <Link> in the background. Each prefetch
  // would otherwise trigger a Supabase session check/refresh here; enough of
  // those firing close together race on the same rotating refresh token and
  // can get the whole session invalidated. Skip auth entirely for prefetches
  // — the real navigation request still gets checked. Never skip for /api:
  // the headers are client-settable, and pages re-check auth while API
  // handlers may not.
  if (
    !request.nextUrl.pathname.startsWith("/api/") &&
    (request.headers.get("next-router-prefetch") ||
      request.headers.get("purpose") === "prefetch")
  ) {
    return NextResponse.next();
  }

  // Fast path: a comfortably-valid session skips the network round trip to
  // Supabase Auth that used to run on EVERY request. When the token nears
  // expiry (<5 min) this returns false and the full path below refreshes it.
  if (sessionLooksFresh(request)) {
    if (request.nextUrl.pathname === "/login") {
      const url = request.nextUrl.clone();
      url.pathname = "/";
      url.search = "";
      return NextResponse.redirect(url);
    }
    return NextResponse.next({ request });
  }

  let cookiesToApply: { name: string; value: string; options?: Record<string, unknown> }[] = [];
  let user = null;

  try {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
            cookiesToApply = cookiesToSet;
          },
        },
      }
    );

    const { data } = await supabase.auth.getUser();
    user = data.user;
  } catch (error) {
    // Bad/missing Supabase env vars, or Supabase unreachable — log it so
    // it's diagnosable in runtime logs, and degrade to "signed out" rather
    // than letting an uncaught exception crash every single request.
    console.error("proxy: failed to resolve Supabase session", error);
    user = null;
  }

  const isPublicPath = PUBLIC_PATHS.some((path) =>
    request.nextUrl.pathname.startsWith(path)
  );

  function withCookies(response: NextResponse) {
    cookiesToApply.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
    return response;
  }

  if (!user && !isPublicPath) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", request.nextUrl.pathname);
    return withCookies(NextResponse.redirect(url));
  }

  if (user && request.nextUrl.pathname === "/login") {
    const url = request.nextUrl.clone();
    url.pathname = "/";
    url.search = "";
    return withCookies(NextResponse.redirect(url));
  }

  return withCookies(NextResponse.next({ request }));
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
