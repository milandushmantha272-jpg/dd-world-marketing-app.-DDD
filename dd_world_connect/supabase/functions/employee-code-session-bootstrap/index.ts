import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};

function respond(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((part) => part.toString(16).padStart(2, "0")).join("");
}

function normalizePhone(value: string | null | undefined): string | null {
  if (!value) return null;
  const phone = value.trim().replace(/[\s()\-]/g, "");
  if (/^0[0-9]{9}$/.test(phone)) return "+94" + phone.slice(1);
  if (/^\+[1-9][0-9]{7,14}$/.test(phone)) return phone;
  return null;
}

function loginEmail(agentCode: string): string | null {
  const code = agentCode.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(code)) return null;
  return code.toLowerCase() + "@login.ddworldconnect.invalid";
}

function resolveRole(roleValue: unknown, teamId: unknown): string {
  const role = String(roleValue ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (role === "owner") return "owner";
  if (role === "team_leader") return "team_leader";
  if (role === "direct_agent") return "direct_agent";
  if (role === "agent") return teamId == null ? "direct_agent" : "agent";
  return "unassigned";
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return respond(405, { code: "METHOD_NOT_ALLOWED", error: "Method not allowed." });

  const authorization = request.headers.get("Authorization") || "";
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  if (!token) return respond(401, { code: "AUTH_REQUIRED", error: "Sign in first." });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return respond(500, { code: "SERVER_CONFIG", error: "Authentication service is not configured." });
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const { data: authData, error: authError } = await admin.auth.getUser(token);
  const authUser = authData.user;
  if (authError || !authUser) return respond(401, { code: "AUTH_REQUIRED", error: "A valid signed-in session is required." });

  let payload: { installation_id?: unknown; platform?: unknown };
  try {
    payload = await request.json();
  } catch {
    return respond(400, { code: "INVALID_BODY", error: "Invalid request body." });
  }

  const installationId = typeof payload.installation_id === "string" ? payload.installation_id.trim() : "";
  const platform = typeof payload.platform === "string" ? payload.platform : "";
  if (installationId.length < 16 || installationId.length > 128 || !["android", "ios", "other"].includes(platform)) {
    return respond(400, { code: "INVALID_DEVICE", error: "Invalid device registration data." });
  }

  const { data: employee, error: employeeError } = await admin
    .from("users")
    .select("id,auth_user_id,name,agent_code,phone,role,status,employment_status,id_approval_status,team_id")
    .eq("auth_user_id", authUser.id)
    .maybeSingle();

  if (employeeError) {
    console.error("Employee lookup failed", employeeError.message);
    return respond(500, { code: "PROFILE_LOOKUP_FAILED", error: "Could not verify employee access." });
  }
  if (!employee) return respond(403, { code: "EMPLOYEE_NOT_FOUND", error: "This login is not linked to a DD WORLD employee." });

  const isApproved = String(employee.status ?? "").toLowerCase() === "active" &&
    String(employee.employment_status ?? "").toUpperCase() === "ACTIVE" &&
    String(employee.id_approval_status ?? "").toUpperCase() === "APPROVED";
  if (!isApproved) {
    return respond(403, { code: "EMPLOYEE_NOT_APPROVED", error: "Employee access is not active and approved. Contact the Owner." });
  }

  const employeeCode = String(employee.agent_code ?? "").trim();
  if (!employeeCode) return respond(403, { code: "EMPLOYEE_CODE_MISSING", error: "An Agent Code is not assigned to this employee. Contact the Owner." });
  const expectedLoginEmail = loginEmail(employeeCode);
  const hasAgentCodePasswordIdentity = Boolean(
    expectedLoginEmail &&
    authUser.email_confirmed_at &&
    authUser.email?.toLowerCase() === expectedLoginEmail
  );
  // Migration bridge: the already-linked Owner may still have an active OTP
  // session after updating the APK. This lets the Owner set the new password
  // from inside the app. All non-Owner accounts must use the Agent Code alias.
  if (!hasAgentCodePasswordIdentity && employee.role !== "owner") {
    return respond(403, { code: "PASSWORD_LOGIN_REQUIRED", error: "Sign in using your Agent Code and Password. Contact the Owner if your login has not been set up." });
  }

  const role = resolveRole(employee.role, employee.team_id);
  if (!["owner", "team_leader", "agent", "direct_agent"].includes(role)) {
    return respond(403, { code: "ROLE_NOT_CONFIGURED", error: "Employee role is missing or invalid. Contact the Owner." });
  }

  const deviceHash = await sha256(employee.id + ":" + installationId);
  const deviceLabel = "ddwc-install:" + deviceHash;
  const pendingToken = "pending:" + employee.id;

  const { data: allDevices, error: deviceLookupError } = await admin
    .from("user_devices")
    .select("id,device_label,platform,is_active")
    .eq("employee_id", employee.id);
  if (deviceLookupError) {
    console.error("Device lookup failed", deviceLookupError.message);
    return respond(500, { code: "DEVICE_LOOKUP_FAILED", error: "Could not verify registered device." });
  }

  const devices = allDevices ?? [];
  const activeDevices = devices.filter((device) => device.is_active === true);
  const revokedInstallation = devices.some((device) =>
    device.is_active !== true && device.device_label === deviceLabel
  );
  if (revokedInstallation) {
    return respond(403, { code: "DEVICE_REGISTRATION_REVOKED", error: "The Owner reset this device registration. Contact the Owner." });
  }

  let deviceId: string;
  const sameInstallation = activeDevices.find((device) => device.device_label === deviceLabel);
  if (sameInstallation) {
    deviceId = sameInstallation.id;
    const { error: seenError } = await admin.from("user_devices")
      .update({ platform, last_seen_at: new Date().toISOString() })
      .eq("id", deviceId).eq("is_active", true);
    if (seenError) return respond(500, { code: "DEVICE_UPDATE_FAILED", error: "Could not refresh registered device." });
  } else {
    if (activeDevices.length > 0) {
      return respond(403, { code: "DEVICE_ALREADY_REGISTERED", error: "This employee is registered on another device. Ask the Owner to reset device registration." });
    }
    const { data: created, error: createError } = await admin.from("user_devices")
      .insert({
        employee_id: employee.id,
        fcm_token: pendingToken,
        platform,
        device_label: deviceLabel,
        is_active: true,
        last_seen_at: new Date().toISOString(),
      })
      .select("id").single();
    if (createError || !created) {
      const { data: racedDevices } = await admin.from("user_devices")
        .select("id,device_label").eq("employee_id", employee.id).eq("is_active", true);
      const raced = (racedDevices ?? []).find((device) => device.device_label === deviceLabel);
      if (!raced) {
        return respond(403, { code: "DEVICE_REGISTRATION_REJECTED", error: "This installation could not be registered. Contact the Owner." });
      }
      deviceId = raced.id;
    } else {
      deviceId = created.id;
    }
  }

  return respond(200, {
    employee_id: employee.id,
    employee_code: employeeCode,
    full_name: employee.name ?? "",
    phone_e164: normalizePhone(employee.phone),
    role,
    device_registration_id: deviceId,
    password_setup_required: employee.role === "owner" && !hasAgentCodePasswordIdentity,
  });
});
