# Walkthrough: Secret storage

Every credential Eagle Bridge used to save in `data.json` now lives in Obsidian's secret storage. `data.json` holds only the id of each secret, so a vault's `.obsidian` folder can be committed to git without leaking anything. Existing credentials are moved on the first load.

## What Was Implemented

### 1. Secret helpers
- **`src/secrets.ts` (new)**: the table of every credential (five AI keys, R2, S3 key pair, WebDAV username and password, ImgHippo, the legacy top-level R2 key) with a stable id for each; `resolveSecret`, which throws `SecretMissingError` ("The secret '<id>' is not set. Pick or create it in Settings → Eagle Bridge.") for an id that is chosen but empty; `resolveAiConfig` and `resolveCloudConfig`, which build a one-use copy of a config with the values filled in; `migrateSecrets`; and `collectSecretIds`/`isValidSecretId`.
- **Migration**: each non-empty plain value with no id is stored under its stable id and the plain field is removed. The same value already under that id is reused. A different value takes a suffixed id (`-2`, `-3`), so an existing secret is never overwritten. An id that is already set is left alone.

### 2. Settings shape
- **`src/types.ts`**: credential fields became id fields (`apiKeySecret`, `accessKeyIdSecret`, `secretAccessKeySecret`, `usernameSecret`, `passwordSecret`, `r2ApiKeySecret`). The custom provider keeps header names in `data.json` and maps each to a secret id in `headerSecrets`. `Resolved*` types describe the in-memory copies, which are never saved.
- **`src/main.ts`**: `loadSettings` migrates first and saves if anything moved. `saveSettings` sets each provider's `enabled` from whether its ids are chosen (`isCloudProviderSetUp`), not from whether the values exist, so `data.json` reads the same on every computer.

### 3. Using the secrets
- **`src/cloud-providers.ts`**: providers take resolved configs. When a secret is missing, `MissingSecretProvider` fails every upload with the message and sends no request, instead of the active provider quietly falling back to another.
- **`src/ai-providers.ts`**, **`src/api.ts`**: resolve the key per request; a missing key becomes an `AiError` or a failed upload result before any request is made.

### 4. Settings screen
- **`src/settings.ts`**: every credential field is now a Secret picker. The custom provider has a header list: a name, a picker and a delete button per row, plus an "Add header" row that checks the name.

### 5. Export and import
- **`src/settings-transfer.ts`**: export format version 2. `settings` carries ids; with "Include passwords and API keys" on, the values sit beside them in `secretValues`. Import accepts v2 files, v1 files and plain `data.json` copies (converted through the same migration into a scratch store). Ids Obsidian would refuse are skipped and listed. The confirmation dialog names any secret that would be overwritten, by id only.

### 6. Build
- **`manifest.json`**: `minAppVersion` is `1.11.4`, the first Obsidian with secret storage. `versions.json` is left for release time.

## Verification & Test Results

### Automated Tests
Ran `node scratch/test_secrets.js` (47 checks; synthetic values only):
- Migration moves and removes every plain credential, stored under stable ids: **Passed**
- Migration is idempotent; an existing id is untouched; a different value takes a suffixed id: **Passed**
- A missing secret gives the clear error, and no request is sent for any cloud provider, the legacy R2 path or the AI client: **Passed**
- `isCloudProviderSetUp` looks at ids only: **Passed**
- Export without values; export with values; import of v2, v1 and plain `data.json` files: **Passed**
- No credential value appears in the script's own output: **Passed**

`npm run build` (tsc and esbuild): **Passed**.

### Regression Testing
No other `scratch/test_*.js` script touches these modules. Lint reports about 250 problems, almost all sentence-case complaints in code this change did not touch; it was not made a gate.

## Manual Verification

Run in a throwaway Obsidian 1.13.7 instance with its own vault, synthetic credentials and a local mock server for WebDAV and the custom provider. Nothing from that run was kept.

1. Seed plain credentials (AI, WebDAV, custom header), load the plugin: **Passed**. `data.json` holds ids only and none of the seeded values; the four `eagle-bridge-…` secrets are in Obsidian's store.
2. Settings screen: **Passed**. The AI key and WebDAV fields are pickers showing the right secret. Picking another secret changed `data.json` to that id.
3. WebDAV "test connection" and an upload to the mock: **Passed**. Requests carried an `Authorization` header. This was run through the provider directly; pasting an image through the editor was not exercised.
4. Empty an in-use secret: **Passed**. The upload failed with the "secret is not set" message and the mock saw no request. The AI "Test connection" button showed the same message. Obsidian has no delete call for a secret in its API, so "deleted" was simulated by setting the value to empty, which the plugin treats as missing.
5. Export with and without values: **Passed**. Without: no `secretValues` and no seeded value in the text. With: four values. Import without values restored the ids but left the secrets empty, so an upload failed with the message; import with values restored them and the upload worked. Obsidian's secret store is shared by all vaults on a computer, so a second vault was not needed; a computer with no secrets was simulated by emptying them.
6. Import of a version 1 export (hand-built to the 1.14.0 shape, not made by 1.14.0): **Passed**. Values went to secret storage under stable ids, and neither `data.json` nor the confirmation dialog contained them.
7. Disable and re-enable the plugin, then restart Obsidian: **Passed** after a normal window close. A first attempt killed the test instance with a forced stop and lost three of four secrets; Obsidian had not yet written them. This looks like a forced stop skipping a flush, not a plugin fault, since the plugin only calls `setSecret`. Worth knowing if Obsidian is ever force-quit right after secrets are saved.

Left for you:
- Judge the header list in the Custom server section (layout, wording, whether it should be simpler). It was not checked visually.
- Try it on your own vault once: first load should move your keys, and `.obsidian` in git should show ids only.

## Follow-ups
- **Release**: not done; waits for your go-ahead. The first load after updating rewrites `data.json`, and an older plugin version then finds no keys.
- **New computer**: secrets live in Obsidian's store, not the vault, so a fresh machine needs the keys entered once, or an export that includes the values.
- **`CLAUDE.md` rewrite**: separate piece of work, planned as a plain `chore(docs)` commit.
- **Commit history**: the commits from TASK-5 to TASK-14 do not compile on their own (types changed before their callers). TASK-13 is the first that builds.
