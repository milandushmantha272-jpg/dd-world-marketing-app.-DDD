import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};
const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json({ error: "POST required." }, 405);

  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (!url || !serviceKey || !anonKey) {
    return json({ error: "Password recovery is temporarily unavailable." }, 503);
  }

  try {
    const body = await req.json();
    const code = typeof body.agent_code === "string" ? body.agent_code.trim().toUpperCase() : "";
    if (code !== "9000") {
      return json({ ok: true, message: "If the Owner account is eligible, a recovery email will be sent." });
    }

    const admin = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });
    const { data: owner, error: ownerError } = await admin
      .from("users")
      .select("id,auth_user_id,agent_code,role,status,employment_status,id_approval_status")
      .eq("agent_code", "9000")
      .maybeSingle();
    if (ownerError) throw ownerError;

    if (owner && owner.role === "owner" && owner.status === "active" &&
        owner.employment_status === "ACTIVE" && owner.id_approval_status === "APPROVED" &&
        owner.auth_user_id) {
      const { data: authRecord, error: authError } = await admin.auth.admin.getUserById(owner.auth_user_id);
      if (authError) throw authError;
      const email = authRecord.user?.email;
      if (email && authRecord.user?.email_confirmed_at) {
        const recoveryClient = createClient(url, anonKey, {
          auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
        });
        const { error } = await recoveryClient.auth.resetPasswordForEmail(email, {
          redirectTo: "com.ddworld.marketing.app://reset-password",
        });
        if (error) throw error;
      }
    }

    return json({ ok: true, message: "If the Owner account is eligible, a recovery email will be sent." });
  } catch (error) {
    console.error("owner-password-recovery failed", error instanceof Error ? error.message : "unknown");
    return json({ error: "Password recovery is temporarily unavailable. Try again later." }, 503);
  }
});