# DD WORLD CONNECT

Enterprise employee and sales management platform for **DD WORLD MARKETING** (telecommunication marketing).

## Stack
- Flutter mobile application
- Supabase Auth (Agent Code + Password), PostgreSQL, Row Level Security (RLS), Edge Functions and Storage
- Supabase Realtime notifications (in-app; Android OS push delivery is not provided by this integration)

## Roles
- Owner: organization-wide control and audited sensitive actions
- Team Leader: assigned team only
- Agent: own records and authorized submissions
- Direct Agent: own records, reporting directly to Owner

## Attendance and GPS implementation
- The Attendance workspace is connected to the authenticated employee profile and supports GPS check-in/check-out, same-day duplicate prevention, attendance history, monthly status counts, team attendance, GPS coordinate review, and leave/half-day requests.
- Location is requested only when the employee taps check-in or check-out. The app rejects denied permissions, disabled location services, and reported GPS accuracy worse than 150 metres.
- Attendance uses the existing `public.attendance` table. Migrations `202610280011_attendance_gps.sql` and `202610280012_attendance_employee_relation.sql` add GPS fields, the event log and leave-request tables, indexes, foreign keys, and role-scoped RLS. Legacy attendance rows with a missing employee reference are preserved; the new FK is deliberately NOT VALID until historical data is reconciled.
- Run `flutter pub get`, `flutter analyze`, and `flutter test` before building. Android runtime GPS permission prompts and real-device location accuracy still require device verification.

## Authentication implementation
The app uses Owner-provisioned Agent Code + Password authentication through Supabase Auth. The phone/SMS OTP provider is not required for employee login. Self-registration is disabled.

After Agent Code + Password verification, the app calls `employee-code-session-bootstrap`. The server verifies the Supabase Auth identity, linked employee record, active and approved status, supported role, and one-active-device rule. The app routes using the role returned by the server. The Owner provisions or resets employee passwords through the authenticated `owner-manage-login-credentials` function. Owner account recovery uses the separate `owner-password-recovery` flow and requires the Supabase Auth redirect URL to be configured.

Owner device reset is implemented through the authenticated `owner-reset-device` Edge Function and an Owner-only screen.

See [authentication setup](docs/authentication-setup.md) for migration order, Supabase provider configuration, deployment and security notes.

## Android runtime permissions
- **Location:** GPS permission and Android Location Services are required only when an employee taps GPS Check In or GPS Check Out. The current AttendanceService requests foreground location at that point and rejects denied permission or poor GPS accuracy; continuous/background location is not required for this attendance flow.
- **Camera:** required when an employee opens QR verification. The Android scanner permission prompt must be accepted on the device.
- **Photos and documents:** profile-photo and document selection use Android's system picker flows; grant access to the selected item rather than broad device-storage access.
- **Notifications:** the current app uses Supabase Realtime for in-app notifications. It does not currently provide Android OS push notifications while the app is closed, so an OS notification permission prompt alone would not enable push delivery.
- Android does not allow an app to silently grant itself protected permissions. Employees must approve the relevant prompts in Android Settings or when the feature is first used.

## Setup
1. Install the current stable Flutter SDK and Android toolchain.
2. Review and apply `supabase/migrations/202610270001_authentication_bridge.sql` to a development copy of the existing DD WORLD Supabase project. Do not apply `docs/reference/greenfield-schema.sql` to the existing project.
3. Apply `supabase/migrations/202610280001_remove_employee_9293.sql` after the bridge migration when setting up a database that still contains the retired employee. Employee code 9293 has been removed from the connected roster; normalized phone duplicate validation returned no duplicate groups.
4. Apply `supabase/migrations/202610280002_employee_management.sql`, then `202610280003_harden_employee_management_rls.sql` and `202610280004_employee_identity_constraints.sql`. These create profile/history/approval tables, photo storage and role-scoped RLS, keep authorization helpers out of the exposed schema, and enforce unique employee codes and normalized phone numbers. All three have been applied to the connected Supabase project.
4. Keep the Supabase Phone Auth provider disabled for this login design. Configure email/password Auth as required by the Agent Code alias identities; do not add an SMS provider.
5. Deploy `employee-session-bootstrap` and `owner-reset-device` Edge Functions with JWT verification enabled.
6. Configure the functions' server-side Supabase environment. Never put the service-role key in Flutter or source control.
7. Run `flutter pub get`, `flutter analyze`, and `flutter test` from this directory.
8. Build with the Supabase URL and publishable key supplied via `--dart-define`.

Example:
```sh
flutter build apk --release \
  --dart-define=SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co \
  --dart-define=SUPABASE_PUBLISHABLE_KEY=YOUR_SUPABASE_PUBLISHABLE_KEY
```

## Security rules
- Never put a Supabase service-role/secret key in the app.
- Never trust a role supplied by the client or user-editable metadata.
- Enforce row access in PostgreSQL RLS and sensitive transitions in server-side functions.
- Require linked, active and approved employee records after Agent Code + Password verification.
- Device registration is a risk control, not proof of identity by itself.
- Collect location only for declared business purposes and with appropriate permission and notice.

## Project status
The Integration branch contains the Agent Code + Password login, server-side employee session bootstrap, Owner-managed employee password provisioning, role dashboard and device-registration checks. Owner password recovery is proposed separately and still requires PR review/merge, Auth redirect configuration and real-device email/deep-link acceptance. Do not treat this branch as a production release until release-branch CI, security review, signed APK verification and real-device tests for all four roles pass.

## Team Management module

The Flutter Team Management module is under `lib/features/teams/` and uses the existing canonical `public.teams` table and `public.users.team_id` assignments.

- **Owner:** create/edit/archive teams, appoint or remove leaders, transfer employees, inspect rosters, statistics and history, and delete only teams without dependent records.
- **Team Leader:** access their assigned team, member roster, team statistics, and scoped transfer/leader history.
- **Agent:** view only the assigned team that RLS permits.
- **Direct Agent:** no team assignment is required; team list access is naturally empty unless a team is assigned.

Team fields include unique team code, name, leader, ACTIVE/INACTIVE/ARCHIVED status, description and creation timestamp. The module includes search/status filtering, team details, create/edit, leader appointment, employee transfer, member roster, sales/activation/attendance statistics, transfer history and leader history.

### Team schema migrations

Apply in order after the employee management migrations:

- `202610280005_team_management.sql` — extends existing teams, adds `team_members`, `team_transfer_history`, `team_leader_history`, `team_audit_logs`, RLS and indexes.
- `202610280006_team_transfer_rpc.sql` — adds an Owner-authorized transactional employee-transfer RPC that preserves the supplied reason in audit history.
- `202610280007_team_rpc_security_and_indexes.sql` — makes public RPC entry points SECURITY INVOKER and adds indexes for audit foreign keys.
- `202610280008_scope_team_history_reads.sql` — limits member enumeration and team history to Owner/Team Leader, with Agents seeing only their assigned team and own membership.
- `202610280009_reconcile_team_leaders.sql` — repairs stale legacy leader IDs, connects the four existing approved Team Leaders to their matching teams, and validates the team foreign keys.
- `202610280010_transfer_reporting_assignment.sql` — updates the transferred employee's reporting relationship to the destination team's leader in the same transaction.

All six Team Management migrations have been applied to the connected Supabase project and the new tables were verified with RLS enabled. The four existing team leaders are now correctly linked to Buddika, Dilan, Dilshan and Nethsara teams. The migration also reconciled four known legacy synthetic roster team IDs to the matching canonical teams (Nethsara, Dilan, Dilshan and Buddhika) so existing employee assignments and team-scoped sales/messages remain consistent. It did not remove employees.

Flutter unit tests for team status/model mapping are in `test/features/teams/team_test.dart`. A fresh Flutter analyze/test/Android build and real-device Agent Code + Password/role testing are still required; no production release is claimed.

