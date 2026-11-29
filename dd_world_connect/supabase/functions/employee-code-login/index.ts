import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

const json = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: corsHeaders });

const clean = (value: unknown) => String(value ?? "").trim();
const LOGIN_DOMAIN = "login.ddworldconnect.invalid";

function normalizeCode(value: string): string | null {
  const code = value.trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(code) ? code : null;
}

function loginEmail(code: string): string {
  return code.toLowerCase() + "@" + LOGIN_DOMAIN;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ code: "METHOD_NOT_ALLOWED", error: "POST required." }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (!supabaseUrl || !serviceRoleKey || !anonKey) {
    return json({ code: "SERVER_CONFIG", error: "Login service is not configured." }, 500);
  }

  let payload: { agent_code?: unknown; password?: unknown };
  try {
    payload = await req.json();
  } catch {
    return json({ code: "INVALID_CREDENTIALS", error: "Agent Code or Password is incorrect." }, 401);
  }

  const code = typeof payload.agent_code === "string" ? normalizeCode(payload.agent_code) : null;
  const password = typeof payload.password === "string" ? payload.password : "";
  if (!code || password.length === 0 || password.length > 128) {
    return json({ code: "INVALID_CREDENTIALS", error: "Agent Code or Password is incorrect." }, 401);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });

  try {
    // Employee codes are resolved only on the server. The client never receives
    // the Auth email or any employee record before password verification.
    const { data: employees, error: employeeError } = await admin
      .from("users")
      .select("id,auth_user_id,agent_code,name,role,status,employment_status,id_approval_status")
      .limit(500);
    if (employeeError || !employees) {
      console.error("Agent Code lookup failed", employeeError?.message);
      return json({ code: "LOGIN_UNAVAILABLE", error: "Login is temporarily unavailable. Try again later." }, 503);
    }

    const matches = employees.filter((row) => clean(row.agent_code).toUpperCase() === code);
    if (matches.length !== 1) {
      return json({ code: "INVALID_CREDENTIALS", error: "Agent Code or Password is incorrect." }, 401);
    }

    const employee = matches[0];
    const approved = String(employee.status ?? "").toLowerCase() === "active" &&
      String(employee.employment_status ?? "").toUpperCase() === "ACTIVE" &&
      String(employee.id_approval_status ?? "").toUpperCase() === "APPROVED";
    if (!approved || !employee.auth_user_id ||
        !["owner", "team_leader", "agent", "direct_agent"].includes(String(employee.role))) {
      return json({ code: "INVALID_CREDENTIALS", error: "Agent Code or Password is incorrect." }, 401);
    }

    const { data: authRecord, error: authRecordError } = await admin.auth.admin.getUserById(employee.auth_user_id);
    const authUser = authRecord?.user;
    if (authRecordError || !authUser?.email || !authUser.email_confirmed_at) {
      return json({ code: "INVALID_CREDENTIALS", error: "Agent Code or Password is incorrect." }, 401);
    }

    const expectedEmail = loginEmail(code);
    if (employee.role !== "owner") {
      const { data: authUsers, error: listError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (listError) throw listError;
      const collision = (authUsers.users ?? []).find((user) =>
        user.email?.toLowerCase() === expectedEmail && user.id !== authUser.id
      );
      if (collision) {
        console.error("Agent Code login alias collision", employee.id);
        return json({ code: "LOGIN_UNAVAILABLE", error: "Login is temporarily unavailable. Contact the Owner." }, 503);
      }
    }

    // Supabase Auth validates the password and applies its token-endpoint
    // rate limits. The Auth email is kept private from the app.
    const signInClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
    });
    const { data: signedIn, error: signInError } = await signInClient.auth.signInWithPassword({
      email: authUser.email,
      password,
    });
    if (signInError || !signedIn.session) {
      return json({ code: "INVALID_CREDENTIALS", error: "Agent Code or Password is incorrect." }, 401);
    }

    let refreshToken = signedIn.session.refresh_token;
    // Keep the Owner's confirmed email unchanged for account recovery. Staff
    // Auth emails are private aliases, not contact addresses.
    if (employee.role !== "owner" && authUser.email.toLowerCase() !== expectedEmail) {
      const { error: updateError } = await admin.auth.admin.updateUserById(authUser.id, {
        email: expectedEmail,
        email_confirm: true,
        user_metadata: {
          ...(authUser.user_metadata ?? {}),
          name: employee.name,
          employee_code: code,
          employee_id: employee.id,
        },
      });
      if (updateError) {
        console.error("Agent Code Auth identity migration failed", updateError.message);
        return json({ code: "LOGIN_UNAVAILABLE", error: "Login is temporarily unavailable. Contact the Owner." }, 503);
      }

      const { data: refreshed, error: refreshError } = await signInClient.auth.refreshSession({ refresh_token: refreshToken });
      if (refreshError || !refreshed.session) {
        return json({ code: "LOGIN_UNAVAILABLE", error: "Login is temporarily unavailable. Try signing in again." }, 503);
      }
      refreshToken = refreshed.session.refresh_token;
    }

    return json({ ok: true, refresh_token: refreshToken });
  } catch (error) {
    console.error("employee-code-login error:", error instanceof Error ? error.message : "unknown error");
    return json({ code: "LOGIN_UNAVAILABLE", error: "Login is temporarily unavailable. Try again later." }, 503);
  }
});
