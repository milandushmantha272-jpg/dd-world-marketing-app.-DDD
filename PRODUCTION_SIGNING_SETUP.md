# DD WORLD CONNECT — Production Signing Setup

## Private signing identity

A new Android release keystore has been generated for package ID `com.ddworld.marketing.app`.

- Keystore file: `dd-world-connect-production.jks`
- Alias: `ddworldconnectrelease`
- Key algorithm: RSA 4096
- Certificate validity: 10,000 days
- SHA-256 certificate fingerprint: `97:2F:29:28:ED:C7:75:B1:93:B9:F9:EA:B0:33:89:6F:1F:4C:3E:C7:C0:F5:11:5F:E5:F2:BD:10:9F:90:4E:72`

The private keystore and passwords are intentionally **not stored in this repository**.

## Configure repository Actions secrets

The repository owner must add the following four secrets under:

GitHub repository → Settings → Secrets and variables → Actions → New repository secret

| Secret name | Value source |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | Matching line in the private signing kit's `github-secrets.txt` |
| `ANDROID_KEY_ALIAS` | Matching line in the private signing kit |
| `ANDROID_KEYSTORE_PASSWORD` | Matching line in the private signing kit |
| `ANDROID_KEY_PASSWORD` | Matching line in the private signing kit |

Copy only the value after the equals sign. Never commit the signing kit, keystore, `key.properties`, or passwords. Do not add Supabase service-role keys to the Android app or these signing secrets.

## Build and verification

After this PR is reviewed and merged to `release/dd-world-connect-v1`:

1. Open Actions → **DD WORLD CONNECT Production Signed APK**.
2. Select **Run workflow** on `release/dd-world-connect-v1`.
3. Confirm the workflow succeeds.
4. Download artifact `dd-world-connect-production-signed-apk`.
5. Confirm the artifact contains `app-release.apk` and `app-release.apk.sha256`.

The workflow runs Flutter analysis and tests, builds with the production Supabase URL and publishable key, verifies the APK signature with Android `apksigner`, verifies package ID `com.ddworld.marketing.app`, and records SHA-256.

## Key custody

Keep at least two secure offline backups of the original JKS file and its passwords. The same key must be used for future updates of this Android application. If the key is lost, future updates may not install as updates over the existing app. Do not distribute the private signing kit to employees.
