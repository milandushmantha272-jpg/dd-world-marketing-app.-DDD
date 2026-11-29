import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

class EmployeeLoginCredentialsScreen extends StatefulWidget {
  const EmployeeLoginCredentialsScreen({super.key});

  @override
  State<EmployeeLoginCredentialsScreen> createState() => _EmployeeLoginCredentialsScreenState();
}

class _EmployeeLoginCredentialsScreenState extends State<EmployeeLoginCredentialsScreen> {
  final SupabaseClient _client = Supabase.instance.client;
  late Future<Map<String, dynamic>> _ownerFuture;
  late Future<List<Map<String, dynamic>>> _employeesFuture;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _reload();
  }

  void _reload() {
    final authId = _client.auth.currentUser?.id;
    _ownerFuture = _loadOwner(authId);
    _employeesFuture = _loadEmployees();
  }

  Future<Map<String, dynamic>> _loadOwner(String? authId) async {
    if (authId == null) throw StateError('Owner session is unavailable. Sign in again.');
    return Map<String, dynamic>.from(await _client
        .from('users')
        .select('id,name,agent_code')
        .eq('auth_user_id', authId)
        .single());
  }

  Future<List<Map<String, dynamic>>> _loadEmployees() async {
    final rows = await _client
        .from('users')
        .select('id,name,agent_code,role')
        .eq('status', 'active')
        .eq('employment_status', 'ACTIVE')
        .eq('id_approval_status', 'APPROVED')
        .neq('role', 'owner')
        .order('name');
    return List<Map<String, dynamic>>.from(rows)
        .where((row) => ['agent', 'team_leader', 'direct_agent'].contains(row['role']))
        .toList();
  }

  Future<String?> _askPassword({required String title, required String employeeCode}) async {
    final password = TextEditingController();
    final confirmation = TextEditingController();
    String? error;
    final result = await showDialog<String>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (dialogContext, setDialogState) => AlertDialog(
          title: Text(title),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('Agent Code: $employeeCode'),
              const SizedBox(height: 12),
              TextField(
                controller: password,
                obscureText: true,
                autofillHints: const [AutofillHints.newPassword],
                decoration: const InputDecoration(
                  labelText: 'New password',
                  helperText: 'At least 12 characters',
                  border: OutlineInputBorder(),
                ),
              ),
              const SizedBox(height: 10),
              TextField(
                controller: confirmation,
                obscureText: true,
                decoration: const InputDecoration(
                  labelText: 'Confirm password',
                  border: OutlineInputBorder(),
                ),
              ),
              if (error != null) ...[
                const SizedBox(height: 10),
                Text(error!, style: const TextStyle(color: Colors.red)),
              ],
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () {
                if (password.text.length < 12 || password.text.length > 128) {
                  setDialogState(() => error = 'Password must be 12 to 128 characters.');
                  return;
                }
                if (password.text != confirmation.text) {
                  setDialogState(() => error = 'The passwords do not match.');
                  return;
                }
                Navigator.pop(dialogContext, password.text);
              },
              child: const Text('Save password'),
            ),
          ],
        ),
      ),
    );
    password.dispose();
    confirmation.dispose();
    return result;
  }

  Future<void> _setOwnerPassword(Map<String, dynamic> owner) async {
    final code = owner['agent_code']?.toString() ?? '';
    final password = await _askPassword(title: 'Set Owner Login Password', employeeCode: code);
    if (password == null) return;
    await _invoke({'action': 'set_my_password', 'password': password});
  }

  Future<void> _setEmployeePassword(Map<String, dynamic> employee) async {
    final code = employee['agent_code']?.toString() ?? '';
    final password = await _askPassword(
      title: 'Set / Reset Employee Password',
      employeeCode: code,
    );
    if (password == null) return;
    await _invoke({
      'action': 'set_employee_password',
      'employee_id': employee['id'].toString(),
      'password': password,
    });
  }

  Future<void> _invoke(Map<String, dynamic> body) async {
    if (_saving) return;
    setState(() => _saving = true);
    try {
      final response = await _client.functions.invoke(
        'owner-manage-login-credentials',
        body: body,
      );
      if (response.status < 200 || response.status >= 300) {
        final data = response.data;
        final message = data is Map ? data['error']?.toString() : null;
        throw StateError(message ?? 'Login credentials could not be saved.');
      }
      if (!mounted) return;
      final successMessage = response.data is Map
          ? (response.data['message']?.toString() ?? 'Login credentials saved.')
          : 'Login credentials saved.';
      if (body['action'] == 'set_my_password') {
        final messenger = ScaffoldMessenger.of(context);
        await _client.auth.signOut();
        if (!mounted) return;
        messenger.showSnackBar(
          const SnackBar(content: Text('Owner password saved. Sign in with your Agent Code and new Password.')),
        );
        Navigator.of(context).popUntil((route) => route.isFirst);
        return;
      }
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(successMessage)),
      );
      setState(_reload);
    } catch (error) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(error.toString().replaceFirst('Exception: ', ''))),
        );
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Employee Login Passwords'),
        actions: [
          IconButton(
            tooltip: 'Refresh',
            onPressed: _saving ? null : () => setState(_reload),
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: Stack(
        children: [
          ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: FutureBuilder<Map<String, dynamic>>(
                    future: _ownerFuture,
                    builder: (context, snapshot) {
                      if (snapshot.connectionState != ConnectionState.done) {
                        return const LinearProgressIndicator();
                      }
                      if (snapshot.hasError || !snapshot.hasData) {
                        return const Text('Owner login details could not be loaded.');
                      }
                      final owner = snapshot.requireData;
                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text('Owner Login', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
                          const SizedBox(height: 6),
                          Text('Agent Code: ${owner['agent_code']?.toString() ?? 'Not assigned'}'),
                          const SizedBox(height: 12),
                          SizedBox(
                            width: double.infinity,
                            child: FilledButton.icon(
                              onPressed: _saving ? null : () => _setOwnerPassword(owner),
                              icon: const Icon(Icons.key),
                              label: const Text('Set / Change Owner Password'),
                            ),
                          ),
                        ],
                      );
                    },
                  ),
                ),
              ),
              const Card(
                child: Padding(
                  padding: EdgeInsets.all(14),
                  child: Text(
                    'Passwords must be at least 12 characters. Give each employee their own password privately. The app does not send or display saved passwords. Only active and approved employees are listed.',
                  ),
                ),
              ),
              const SizedBox(height: 8),
              const Text('Active Employees', style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold)),
              const SizedBox(height: 8),
              FutureBuilder<List<Map<String, dynamic>>>(
                future: _employeesFuture,
                builder: (context, snapshot) {
                  if (snapshot.connectionState != ConnectionState.done) {
                    return const Center(child: Padding(
                      padding: EdgeInsets.all(24),
                      child: CircularProgressIndicator(),
                    ));
                  }
                  if (snapshot.hasError) {
                    return Text('Employee list could not be loaded: ${snapshot.error}');
                  }
                  final employees = snapshot.data ?? [];
                  if (employees.isEmpty) return const Text('No active, approved employees found.');
                  return Column(
                    children: employees.map((employee) {
                      final code = employee['agent_code']?.toString() ?? 'No Agent Code';
                      final role = employee['role']?.toString().replaceAll('_', ' ') ?? '';
                      return Card(
                        child: ListTile(
                          title: Text(employee['name']?.toString() ?? 'Employee'),
                          subtitle: Text('$code • $role • Owner-managed login'),
                          trailing: IconButton(
                            tooltip: 'Set / reset password',
                            onPressed: _saving ? null : () => _setEmployeePassword(employee),
                            icon: const Icon(Icons.key_rounded),
                          ),
                        ),
                      );
                    }).toList(),
                  );
                },
              ),
            ],
          ),
          if (_saving)
            const Positioned(
              top: 0,
              left: 0,
              right: 0,
              child: LinearProgressIndicator(),
            ),
        ],
      ),
    );
  }
}
