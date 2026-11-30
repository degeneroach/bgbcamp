import { createHmac, timingSafeEqual } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireCurrentUser } from "@/lib/current-user";
import { createAdminClient } from "@/lib/supabase/admin";

// Completes the Shopify OAuth install: verifies the HMAC and state nonce,
// exchanges the code for a permanent Admin API access token, and stores it
// server-side (shopify_connections). The token never leaves the server.
export async function GET(request: NextRequest) {
  const { role, organization } = await requireCurrentUser();
  if (role !== "owner" && role !== "admin") {
    return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  }

  const clientId = process.env.SHOPIFY_APP_CLIENT_ID;
  const clientSecret = process.env.SHOPIFY_APP_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    return NextResponse.json(
      { error: "SHOPIFY_APP_CLIENT_ID / SHOPIFY_APP_CLIENT_SECRET not configured" },
      { status: 500 }
    );
  }

  const params = request.nextUrl.searchParams;
  const shop = params.get("shop") ?? "";
  const code = params.get("code");
  const hmac = params.get("hmac");
  const state = params.get("state");

  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop) || !code || !hmac) {
    return NextResponse.json({ error: "Missing or invalid parameters" }, { status: 400 });
  }

  const expectedState = request.cookies.get("shopify_oauth_state")?.value;
  if (!expectedState || state !== expectedState) {
    return NextResponse.json({ error: "State mismatch — restart the install" }, { status: 400 });
  }

  // HMAC check per Shopify's spec: all params except hmac, sorted, joined
  // with &, HMAC-SHA256 hex keyed with the app's client secret.
  const message = [...params.entries()]
    .filter(([key]) => key !== "hmac")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
  const digest = createHmac("sha256", clientSecret).update(message).digest("hex");
  const a = Buffer.from(digest, "utf8");
  const b = Buffer.from(hmac, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ error: "HMAC verification failed" }, { status: 400 });
  }

  const tokenRes = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code }),
    cache: "no-store",
  });
  if (!tokenRes.ok) {
    return NextResponse.json(
      { error: `Token exchange failed (${tokenRes.status}): ${(await tokenRes.text()).slice(0, 200)}` },
      { status: 502 }
    );
  }
  const tokenJson = await tokenRes.json();

  const admin = createAdminClient();
  const { error } = await admin.from("shopify_connections").upsert(
    {
      organization_id: organization.id,
      shop_domain: shop.toLowerCase(),
      access_token: tokenJson.access_token,
      scopes: tokenJson.scope ?? null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "organization_id" }
  );
  if (error) {
    return NextResponse.json({ error: `Could not store connection: ${error.message}` }, { status: 500 });
  }

  const response = NextResponse.redirect(
    `${(process.env.NEXT_PUBLIC_APP_URL ?? "https://bgbcamp.com").replace(/\/$/, "")}/tools/revenue?connected=shopify`
  );
  response.cookies.set("shopify_oauth_state", "", { maxAge: 0, path: "/" });
  return response;
}
