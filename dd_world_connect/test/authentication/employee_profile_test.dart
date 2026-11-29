import 'package:flutter_test/flutter_test.dart';
import 'package:supabase_flutter/supabase_flutter.dart';
import 'package:dd_world_connect/features/authentication/data/auth_repository.dart';
import 'package:dd_world_connect/features/authentication/domain/employee_profile.dart';

void main() {
  group('EmployeeRoleX.parse', () {
    test('maps all supported server roles', () {
      expect(EmployeeRoleX.parse('owner'), EmployeeRole.owner);
      expect(EmployeeRoleX.parse('team_leader'), EmployeeRole.teamLeader);
      expect(EmployeeRoleX.parse('agent'), EmployeeRole.agent);
      expect(EmployeeRoleX.parse('direct_agent'), EmployeeRole.directAgent);
    });

    test('rejects unknown roles instead of granting a default role', () {
      expect(
        () => EmployeeRoleX.parse('administrator'),
        throwsA(isA<FormatException>()),
      );
    });
  });

  test('parses an authorized employee profile without requiring a phone number', () {
    final profile = EmployeeProfile.fromJson({
      'employee_id': 'employee-uuid',
      'employee_code': 'DD-0037',
      'full_name': 'Test Agent',
      'role': 'agent',
      'device_registration_id': 'device-uuid',
      'password_setup_required': true,
    });

    expect(profile.id, 'employee-uuid');
    expect(profile.employeeCode, 'DD-0037');
    expect(profile.role, EmployeeRole.agent);
    expect(profile.phoneE164, isNull);
    expect(profile.passwordSetupRequired, isTrue);
  });

  test('rejects incomplete profiles instead of guessing fields', () {
    expect(
      () => EmployeeProfile.fromJson({'role': 'agent'}),
      throwsA(isA<FormatException>()),
    );
  });

  group('AuthRepository Agent Code normalization', () {
    final repository = AuthRepository(
      client: SupabaseClient('https://example.supabase.co', 'test-anon-key'),
    );

    test('normalizes employee codes to uppercase', () {
      expect(repository.normalizeAgentCode(' dd-0037 '), 'DD-0037');
    });

    test('maps an Agent Code to the private Supabase Auth alias', () {
      expect(
        repository.loginEmailForAgentCode('DD-0037'),
        'dd-0037@login.ddworldconnect.invalid',
      );
    });

    test('rejects invalid employee codes', () {
      expect(
        () => repository.normalizeAgentCode('bad code'),
        throwsA(isA<AuthInputException>()),
      );
    });
  });
}
