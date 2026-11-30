import { randomBytes } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireCurrentUser } from "@/lib/current-user";

// Kicks off the Shopify OAuth install for a store: admin-only, sets a state
// nonce cookie, and sends the browser to Shopify's authorize screen. The
// callback route completes the handshake and stores the token server-side.
export async function GET(request: NextRequest) {
  const { role } = await requireCurrentUser();
  if (role !== "owner" && role !== "admin") {
    return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  }

  const shop = request.nextUrl.searchParams.get("shop");
  if (!shop || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop)) {
    return NextResponse.json({ error: "Pass ?shop=yourstore.myshopify.com" }, { status: 400 });
  }

  const clientId = process.env.SHOPIFY_APP_CLIENT_ID;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (!clientId || !appUrl) {
    return NextResponse.json(
      { error: "SHOPIFY_APP_CLIENT_ID / NEXT_PUBLIC_APP_URL not configured" },
      { status: 500 }
    );
  }

  const state = randomBytes(16).toString("hex");
  const params = new URLSearchParams({
    client_id: clientId,
    // read_all_orders lifts the API's 60-day order-history limit.
    scope: "read_orders,read_all_orders",
    redirect_uri: `${appUrl.replace(/\/$/, "")}/api/shopify/callback`,
    state,
  });

  const response = NextResponse.redirect(
    `https://${shop}/admin/oauth/authorize?${params}`
  );
  response.cookies.set("shopify_oauth_state", state, {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    maxAge: 600,
    path: "/",
  });
  return response;
}
