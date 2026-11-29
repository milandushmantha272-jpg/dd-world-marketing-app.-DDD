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
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 128;
const LOGIN_DOMAIN = "login.ddworldconnect.invalid";

function loginEmail(agentCode: string): string | null {
  const code = agentCode.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(code)) return null;
  return code.toLowerCase() + "@" + LOGIN_DOMAIN;
}

function validPassword(value: string): boolean {
  return value.length >= MIN_PASSWORD_LENGTH && value.length <= MAX_PASSWORD_LENGTH;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ code: "METHOD_NOT_ALLOWED", error: "POST required." }, 405);

  const authorization = req.headers.get("Authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token) return json({ code: "AUTH_REQUIRED", error: "Owner sign-in is required." }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY");
  if (!supabaseUrl || !serviceRoleKey) return json({ code: "SERVER_CONFIG", error: "Login management is not configured." }, 500);

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });

  try {
    const { data: authData, error: authError } = await admin.auth.getUser(token);
    if (authError || !authData.user) return json({ code: "AUTH_REQUIRED", error: "Owner sign-in is required." }, 401);

    const { data: owner, error: ownerError } = await admin
      .from("users")
      .select("id,auth_user_id,agent_code,name,role,status,employment_status,id_approval_status")
      .eq("auth_user_id", authData.user.id)
      .maybeSingle();
    if (ownerError) throw ownerError;
    if (!owner || owner.role !== "owner" || owner.status !== "active" ||
        owner.employment_status !== "ACTIVE" || owner.id_approval_status !== "APPROVED") {
      return json({ code: "OWNER_REQUIRED", error: "Only the active, approved Owner can manage employee passwords." }, 403);
    }

    const body = await req.json();
    const action = clean(body.action);
    const password = typeof body.password === "string" ? body.password : "";
    if (!validPassword(password)) {
      return json({ code: "PASSWORD_POLICY", error: "Use a password between 12 and 128 characters." }, 400);
    }

    if (action === "set_my_password") {
      const email = loginEmail(clean(owner.agent_code));
      if (!email) return json({ code: "OWNER_CODE_MISSING", error: "Assign a valid Agent Code to the Owner account first." }, 400);

      const { data: ownerCodes, error: ownerCodeError } = await admin.from("users").select("id,agent_code");
      if (ownerCodeError) throw ownerCodeError;
      const normalizedOwnerCode = clean(owner.agent_code).toUpperCase();
      if ((ownerCodes ?? []).some((row) =>
        row.id !== owner.id && clean(row.agent_code).toUpperCase() === normalizedOwnerCode
      )) {
        return json({ code: "DUPLICATE_AGENT_CODE", error: "The Owner Agent Code is assigned to another employee. Correct the duplicate first." }, 409);
      }

      const { data: authUsers, error: listError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (listError) throw listError;
      const collision = (authUsers.users ?? []).find((user) =>
        user.email?.toLowerCase() === email && user.id !== owner.auth_user_id
      );
      if (collision) return json({ code: "LOGIN_CODE_IN_USE", error: "This Agent Code is already linked to another login. Contact support." }, 409);

      const { error: updateError } = await admin.auth.admin.updateUserById(owner.auth_user_id, {
        email,
        email_confirm: true,
        password,
        user_metadata: { name: owner.name, employee_code: owner.agent_code, employee_id: owner.id },
      });
      if (updateError) throw updateError;
      return json({ ok: true, message: "Owner Agent Code login password has been set." });
    }

    if (action !== "set_employee_password") {
      return json({ code: "INVALID_ACTION", error: "Unsupported login management action." }, 400);
    }

    const employeeId = clean(body.employee_id);
    if (!employeeId) return json({ code: "EMPLOYEE_ID_REQUIRED", error: "Select an employee." }, 400);

    const { data: employee, error: employeeError } = await admin
      .from("users")
      .select("id,auth_user_id,agent_code,name,role,status,employment_status,id_approval_status")
      .eq("id", employeeId)
      .maybeSingle();
    if (employeeError) throw employeeError;
    if (!employee) return json({ code: "EMPLOYEE_NOT_FOUND", error: "Employee record not found." }, 404);
    if (employee.role === "owner") return json({ code: "OWNER_PROTECTED", error: "Use the Owner's own login setup instead." }, 403);
    if (!["agent", "team_leader", "direct_agent"].includes(employee.role)) {
      return json({ code: "ROLE_NOT_SUPPORTED", error: "This employee role cannot use the employee login." }, 400);
    }
    if (employee.status !== "active" || employee.employment_status !== "ACTIVE" ||
        employee.id_approval_status !== "APPROVED") {
      return json({ code: "EMPLOYEE_NOT_APPROVED", error: "Only active and approved employees can receive login access." }, 403);
    }

    const code = clean(employee.agent_code).toUpperCase();
    const email = loginEmail(code);
    if (!email) return json({ code: "EMPLOYEE_CODE_MISSING", error: "Assign a valid Agent Code before setting a password." }, 400);

    const { data: codeRows, error: codeError } = await admin
      .from("users")
      .select("id,agent_code");
    if (codeError) throw codeError;
    if ((codeRows ?? []).some((row) =>
      row.id !== employee.id && clean(row.agent_code).toUpperCase() === code
    )) {
      return json({ code: "DUPLICATE_AGENT_CODE", error: "This Agent Code is assigned to more than one employee. Correct the duplicate before setting a password." }, 409);
    }

    const { data: authUsers, error: listError } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (listError) throw listError;
    const existingByEmail = (authUsers.users ?? []).find((user) => user.email?.toLowerCase() === email);
    if (existingByEmail && existingByEmail.id !== employee.auth_user_id &&
        existingByEmail.user_metadata?.employee_id !== employee.id) {
      return json({ code: "LOGIN_CODE_IN_USE", error: "This Agent Code is already linked to another login. Contact support." }, 409);
    }

    let authUserId = employee.auth_user_id as string | null;
    let createdNewUser = false;
    if (authUserId) {
      const { error: updateError } = await admin.auth.admin.updateUserById(authUserId, {
        email,
        email_confirm: true,
        password,
        user_metadata: { name: employee.name, employee_code: code, employee_id: employee.id },
      });
      if (updateError) throw updateError;
    } else if (existingByEmail) {
      authUserId = existingByEmail.id;
      const { error: updateError } = await admin.auth.admin.updateUserById(authUserId, {
        email,
        email_confirm: true,
        password,
        user_metadata: { name: employee.name, employee_code: code, employee_id: employee.id },
      });
      if (updateError) throw updateError;
    } else {
      const { data: created, error: createError } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { name: employee.name, employee_code: code, employee_id: employee.id },
      });
      if (createError || !created.user) throw createError || new Error("Could not create employee login.");
      authUserId = created.user.id;
      createdNewUser = true;
    }

    const { data: linked, error: linkError } = await admin.from("users")
      .update({ auth_user_id: authUserId })
      .eq("id", employee.id)
      .eq("status", "active")
      .eq("employment_status", "ACTIVE")
      .eq("id_approval_status", "APPROVED")
      .select("id")
      .maybeSingle();
    if (linkError || !linked) {
      if (createdNewUser && authUserId) await admin.auth.admin.deleteUser(authUserId, true);
      if (linkError) throw linkError;
      return json({ code: "EMPLOYEE_STATUS_CHANGED", error: "The employee status changed. Refresh the list and try again." }, 409);
    }

    return json({ ok: true, message: "Employee Agent Code login password has been saved." });
  } catch (error) {
    console.error("owner-manage-login-credentials error:", error instanceof Error ? error.message : "unknown error");
    return json({ code: "LOGIN_MANAGEMENT_FAILED", error: "Could not save login credentials. Check the employee record and try again." }, 500);
  }
});
