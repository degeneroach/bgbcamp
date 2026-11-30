"use server";

import { revalidatePath } from "next/cache";
import { requireCurrentUser } from "@/lib/current-user";
import { createAdminClient } from "@/lib/supabase/admin";

export async function setLandedCost(
  sku: string,
  value: number | null
): Promise<{ ok: boolean; error?: string }> {
  const { role, organization } = await requireCurrentUser();
  if (role !== "owner" && role !== "admin") return { ok: false, error: "Not allowed." };
  if (value !== null && (Number.isNaN(value) || value < 0)) {
    return { ok: false, error: "Enter a cost of 0 or more." };
  }

  const admin = createAdminClient();
  const { error } = await admin
    .from("amazon_products")
    .update({ landed_cost: value })
    .eq("organization_id", organization.id)
    .eq("sku", sku.toUpperCase());
  if (error) return { ok: false, error: error.message };

  revalidatePath("/tools/contribution");
  return { ok: true };
}
