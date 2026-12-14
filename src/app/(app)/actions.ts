"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requireCurrentUser } from "@/lib/current-user";

export interface RenameOrgResult {
  ok: boolean;
  error?: string;
}

export async function renameOrganization(name: string): Promise<RenameOrgResult> {
  const trimmed = name.trim();
  if (trimmed.length < 2) {
    return { ok: false, error: "Give your organization a name." };
  }

  const { organization, role } = await requireCurrentUser();
  // RLS only lets admins update the org; without this check a member's
  // rename matched zero rows and still reported success.
  if (role !== "owner" && role !== "admin") {
    return { ok: false, error: "Only admins can rename the organization." };
  }
  const supabase = await createClient();

  const { error } = await supabase
    .from("organizations")
    .update({ name: trimmed })
    .eq("id", organization.id);

  if (error) return { ok: false, error: error.message };

  revalidatePath("/", "layout");
  return { ok: true };
}
