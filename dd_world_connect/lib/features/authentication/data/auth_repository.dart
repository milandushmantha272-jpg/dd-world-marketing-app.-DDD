import 'package:supabase_flutter/supabase_flutter.dart';

import '../domain/employee_profile.dart';
import 'device_registration_service.dart';

class AuthRepository {
  AuthRepository({
    SupabaseClient? client,
    DeviceRegistrationService? deviceRegistration,
  })  : _client = client ?? Supabase.instance.client,
        _deviceRegistration = deviceRegistration ?? DeviceRegistrationService();

  final SupabaseClient _client;
  final DeviceRegistrationService _deviceRegistration;

  String normalizeAgentCode(String input) {
    final code = input.trim().toUpperCase();
    if (!RegExp(r'^[A-Z0-9][A-Z0-9_-]{1,31}$').hasMatch(code)) {
      throw const AuthInputException('Enter your valid DD WORLD Agent Code.');
    }
    return code;
  }

  Future<void> signInWithAgentCodePassword({
    required String agentCode,
    required String password,
  }) async {
    final code = normalizeAgentCode(agentCode);
    if (password.isEmpty) {
      throw const AuthInputException('Enter your password.');
    }

    FunctionResponse response;
    try {
      response = await _client.functions.invoke(
        'employee-code-login',
        body: {'agent_code': code, 'password': password},
      );
    } on FunctionException {
      throw const AuthInputException('Login failed. Check your Agent Code and Password, or contact the Owner.');
    }

    if (response.status < 200 || response.status >= 300 || response.data is! Map) {
      throw const AuthInputException('Login failed. Check your Agent Code and Password, or contact the Owner.');
    }
    final refreshToken = (response.data as Map)['refresh_token']?.toString();
    if (refreshToken == null || refreshToken.isEmpty) {
      throw const AuthInputException('The login service returned an invalid session. Contact the Owner.');
    }
    await _client.auth.setSession(refreshToken);
  }

  Future<void> requestOwnerPasswordRecovery() async {
    FunctionResponse response;
    try {
      response = await _client.functions.invoke(
        'owner-password-recovery',
        body: {'agent_code': '9000'},
      );
    } on FunctionException {
      throw const AuthInputException('Could not send the recovery email. Try again later.');
    }
    if (response.status < 200 || response.status >= 300) {
      throw const AuthInputException('Could not send the recovery email. Try again later.');
    }
  }

  Future<void> updatePassword(String password) async {
    if (password.length < 12 || password.length > 128) {
      throw const AuthInputException('Use a password between 12 and 128 characters.');
    }
    if (_client.auth.currentSession == null) {
      throw const AuthInputException('The recovery link is invalid or has expired. Request a new link.');
    }
    await _client.auth.updateUser(UserAttributes(password: password));
  }

  /// Must be called after password sign-in and on every app cold start.
  /// The server checks employee status/approval and the one permitted installation.
  Future<EmployeeProfile> bootstrapSession() async {
    final session = _client.auth.currentSession;
    if (session == null) {
      throw const AuthBlockedException('Please sign in again.');
    }

    final installationId = await _deviceRegistration.getInstallationId();
    FunctionResponse response;
    try {
      response = await _client.functions.invoke(
        'employee-code-session-bootstrap',
        body: {
          'installation_id': installationId,
          'platform': _deviceRegistration.platform,
        },
      );
    } on FunctionException catch (error) {
      throw AuthBlockedException(_messageFromResponse(error.details));
    }

    if (response.status < 200 || response.status >= 300) {
      throw AuthBlockedException(_messageFromResponse(response.data));
    }
    final data = response.data;
    if (data is! Map) {
      throw const AuthBlockedException('The server returned an invalid employee profile.');
    }
    return EmployeeProfile.fromJson(Map<String, dynamic>.from(data));
  }

  Future<void> ownerResetDeviceRegistration(String employeeCode) async {
    final code = employeeCode.trim();
    if (code.isEmpty) {
      throw const AuthInputException('Enter the employee code.');
    }
    FunctionResponse response;
    try {
      response = await _client.functions.invoke(
        'owner-reset-device',
        body: {'employee_code': code},
      );
    } on FunctionException catch (error) {
      throw AuthBlockedException(_messageFromResponse(error.details));
    }
    if (response.status < 200 || response.status >= 300) {
      throw AuthBlockedException(_messageFromResponse(response.data));
    }
  }

  Future<void> signOut() => _client.auth.signOut();

  String _messageFromResponse(Object? data) {
    if (data is Map) {
      final code = data['code']?.toString();
      final message = data['error']?.toString() ?? data['message']?.toString();
      if (code == 'DEVICE_ALREADY_REGISTERED') {
        return 'This employee is registered on another device. Ask the Owner to reset the device registration.';
      }
      if (code == 'DEVICE_REGISTRATION_REVOKED') {
        return 'The Owner reset this device registration. Contact the Owner.';
      }
      if (code == 'DEVICE_REGISTRATION_REJECTED') {
        return 'This installation cannot be registered. Contact the Owner for assistance.';
      }
      if (code == 'EMPLOYEE_NOT_APPROVED' || code == 'EMPLOYEE_NOT_FOUND') {
        return 'This employee account is not active and approved. Contact the Owner.';
      }
      if (message != null && message.isNotEmpty) return message;
    }
    return 'Sign-in could not be completed. Check your connection or contact the Owner.';
  }
}

class AuthInputException implements Exception {
  const AuthInputException(this.message);
  final String message;
  @override
  String toString() => message;
}

class AuthBlockedException implements Exception {
  const AuthBlockedException(this.message);
  final String message;
  @override
  String toString() => message;
}
