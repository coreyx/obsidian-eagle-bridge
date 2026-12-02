---
status: approved
---

# Move credentials from data.json into Obsidian secret storage

Every credential the plugin saves (AI provider API keys, cloud provider keys, usernames and passwords, and the custom upload provider's header values) moves out of `data.json` into Obsidian's secret storage (`app.secretStorage`). `data.json` keeps only the id of each secret, so a vault's `.obsidian` folder can be committed to git without leaking anything.

## User Review Required

> [!IMPORTANT]
> **The first load after updating rewrites `data.json` and cannot be undone by downgrading.** Each plain credential is copied into secret storage, then deleted from `data.json`. An older plugin version will find no keys and treat every provider as unconfigured.

> [!IMPORTANT]
> **`minAppVersion` rises from 1.5.7 to 1.11.4**, the first Obsidian version with `app.secretStorage` and `SecretComponent`. Obsidian will not load the plugin on anything older.

> [!IMPORTANT]
> **Secrets live in Obsidian's store, not in the vault.** Committing `.obsidian` carries the ids but not the values. On a second computer, each provider shows "secret not set" until its secret is entered once. Uploads and AI calls fail with a clear message instead of sending an unauthenticated request.

> [!NOTE]
> Obsidian's secret store is shared by all plugins in the vault, not private to this one. Ids are prefixed `eagle-bridge-` to avoid collisions. Migration never overwrites an existing secret that has a different value under the id it wants: it picks the next free suffixed id (`-2`, `-3`, …) instead.

> [!NOTE]
> Settings export/import changes shape (`formatVersion` 2). Files exported by earlier versions, including plain copies of `data.json`, still import: their plain credentials are converted on the way in.

> [!NOTE]
> `s3.accessKeyId` and `webdav.username` are treated as credentials and move too, as requested, even though they are identifiers rather than passwords.

## Open Questions

1. **Custom upload headers UI.** Nothing in the settings tab edits `cloudProviders.custom.headers` today; it only arrives through `data.json` or import. After migration, header values are secret ids, so there has to be somewhere to pick a secret per header. This plan adds a small list (one row per header: name, secret picker, remove) plus an "Add header" row. Say so if you would rather migrate and resolve headers with no UI at all.
2. **Release version.** The saved settings shape changes and `minAppVersion` rises, which argues for more than a patch bump. Decided at release time, with you, through `prepare-release`. Nothing is tagged or published as part of this plan.

## Design

**Persisted versus resolved shape.** Saved settings hold ids. At the moment of use, a copy of the config is built with the values filled in, in memory only. Provider classes and clients keep receiving plain values, so their request code barely changes. Resolved copies are never passed to `saveData`.

| Credential | Saved field (replaces) | Secret id |
|---|---|---|
| AI keys | `aiProviders.<p>.apiKeySecret` (`apiKey`) for `anthropic`, `openai`, `gemini`, `openai-compatible`, `lmstudio` | `eagle-bridge-ai-<p>-api-key` |
| R2 | `cloudProviders.r2.apiKeySecret` (`apiKey`) | `eagle-bridge-r2-api-key` |
| ImgHippo | `cloudProviders.imghippo.apiKeySecret` (`apiKey`) | `eagle-bridge-imghippo-api-key` |
| S3 | `cloudProviders.s3.accessKeyIdSecret`, `secretAccessKeySecret` | `eagle-bridge-s3-access-key-id`, `eagle-bridge-s3-secret-access-key` |
| WebDAV | `cloudProviders.webdav.usernameSecret`, `passwordSecret` | `eagle-bridge-webdav-username`, `eagle-bridge-webdav-password` |
| Custom | `cloudProviders.custom.headerSecrets: Record<headerName, secretId>` (`headers`) | `eagle-bridge-custom-header-<slug of name>` |
| Legacy R2 | top-level `r2ApiKeySecret` (`r2ApiKey`) | `eagle-bridge-legacy-r2-api-key` |

Ids must be lowercase alphanumeric with dashes (Obsidian's rule), so header names are slugified for their ids while the original name stays the map key.

**Missing versus unset.** An unset id means "no credential", and existing "Add your … key" checks stay. An id that is set but has no value in storage is an error with a message naming the secret and where to fix it. LM Studio and OpenAI-compatible servers may legitimately run without a key, so for them an unset id just sends no `Authorization` header.

## Proposed Changes

### Secrets core

#### [NEW] `src/secrets.ts`
- [x] **TASK-1:** Define the credential table (field path, stable id, required-or-optional) for every row above, as the single source the migration, resolvers, settings tab and export/import all read, so a credential added later is one table row. Import only types from `obsidian` so the module can run in a plain Node script.
- [x] **TASK-2:** Add `SecretReader` (`getSecret(id): string | null`) and `SecretStore` (adds `setSecret`) interfaces, `SecretMissingError`, and `resolveSecret(reader, id)`. It returns `''` for an unset id and throws `SecretMissingError` ("The secret '<id>' is not set. Pick or create it in Settings → Eagle Bridge.") when the id is set but has no value. The message never contains a secret value.
- [x] **TASK-3:** Add `resolveAiConfig(reader, config)` and `resolveCloudConfig(reader, config)`, each returning a new object with plain values filled in, including custom header values from `headerSecrets`. Neither mutates its input.
- [x] **TASK-4:** Add `migrateSecrets(settings, store)`, returning whether anything changed. For each non-empty plain value with no id: reuse the stable id if storage already holds the same value there, take the next suffixed id if it holds a different one, otherwise `setSecret`; then set the id field and delete the plain field. Covers the legacy top-level `r2ApiKey` and each custom header value. An existing id is left untouched. Tolerates missing providers and fields in old saved data.

### Types and defaults

#### [MODIFY] `src/types.ts`
- [x] **TASK-5:** Replace the plain credential fields on `AiProviderConfig`, `R2ProviderConfig`, `S3ProviderConfig`, `WebDAVProviderConfig`, `ImgHippoProviderConfig` and `CustomProviderConfig` with the id fields above; add resolved counterparts (`Resolved…`) holding the plain values for provider classes and clients; update `DEFAULT_SETTINGS` (ids `''`, `headerSecrets: {}`); keep `r2ApiKey` only as an optional legacy field read by migration, replaced by `r2ApiKeySecret`.

### Loading, saving and use

#### [MODIFY] `src/main.ts`
- [ ] **TASK-6:** In `loadSettings`, run `migrateSecrets(this.settings, this.app.secretStorage)` before the other migrations and save when it reports a change, so the first load leaves `data.json` with no credential values. Fill missing provider entries so a `data.json` that predates a provider still loads.
- [ ] **TASK-7:** In `getActiveCloudProvider`, resolve the active provider's config through `resolveCloudConfig`, and the legacy R2 fallback through `r2ApiKeySecret`. A missing secret surfaces as an upload failure with the clear message, not an unauthenticated request.
- [ ] **TASK-8:** In `saveSettings`, compute each provider's `enabled` flag with the new `isCloudProviderConfigured(config, reader)`. In `applyImportedSettings`, write any imported secret values to storage before saving the settings.

#### [MODIFY] `src/api.ts`
- [ ] **TASK-9:** Stop copying `r2ApiKey` out of settings in the constructor and `updateSettings`. Resolve the legacy R2 key through a secret reader at upload time (`src/api.ts:268`, `:316`) so no key is held in a field, and fail with the clear message when it is missing.

#### [MODIFY] `src/cloud-providers.ts`
- [ ] **TASK-10:** Make `createCloudProvider(config, reader)` and `isCloudProviderConfigured(config, reader)` take the persisted config and a reader. `isCloudProviderConfigured` is true only when every required secret resolves non-empty. Provider classes (`R2Provider`, `S3Provider`, `WebDAVProvider`, `ImgHippoProvider`, `CustomProvider`) take the resolved config, so request code is unchanged. A missing secret returns `{ success: false, error }` before any `fetch`.

#### [MODIFY] `src/ai-providers.ts`
- [ ] **TASK-11:** Resolve the config at the top of `createClient`, `listAiModels` and the LM Studio detection path, so `AnthropicClient` and `OpenAiStyleClient` receive plain values. A missing secret throws `AiError` with the clear message. No key or `Authorization` value ever appears in an error string or log line.

### Settings tab

#### [MODIFY] `src/settings.ts`
- [ ] **TASK-12:** Replace the password text inputs for the five AI providers (`src/settings.ts:838` and its siblings) with `new SecretComponent(this.app, el).setValue(id).onChange(...)`, saving the chosen id. Provider "Detect"/"List models" buttons use the resolved config.
- [ ] **TASK-13:** Do the same for the cloud providers: R2 `apiKey`, ImgHippo `apiKey`, S3 `accessKeyId` and `secretAccessKey`, WebDAV `username` and `password` (`src/settings.ts:1382`–`1539`). The WebDAV and ImgHippo "Test" buttons resolve first and show the clear message when a secret is missing.
- [ ] **TASK-14:** Add the custom provider's header list: one row per entry in `headerSecrets` (name, `SecretComponent`, remove button) and an "Add header" row. Header values are never shown.
- [ ] **TASK-15:** Update the export/import wiring (`src/settings.ts:1153`, `:1225`): the "Include passwords and API keys" toggle now means "include secret values". Without it the export carries ids only. The import preview lists secret names, never values.

### Export and import

#### [MODIFY] `src/settings-transfer.ts`
- [ ] **TASK-16:** Stop treating `*Secret` id fields and `headerSecrets` as secrets in `isSecretSettingName`, since ids are names, not values, and must survive a "without passwords" export. Write `formatVersion` 2 with an optional `secretValues: Record<id, string>`, present only when the export includes secrets (values read from storage through a reader passed to `buildSettingsExport`).
- [ ] **TASK-17:** In `planSettingsImport`, accept formatVersion 1 files and plain `data.json` copies by translating legacy plain credential fields (and `headers`, `r2ApiKey`) into ids plus `secretValues` through the same credential table. Return `secretValues` on the plan and report `changed` paths by id name only.

### Tests and manifest

#### [NEW] `scratch/test_secrets.js`
- [ ] **TASK-18:** Regression script, run with `node scratch/test_secrets.js`. It bundles `src/secrets.ts`, `src/settings-transfer.ts` and `src/cloud-providers.ts` with esbuild (with an `obsidian` stub) into the system temp directory and uses a fake in-memory secret store seeded only with obviously synthetic values. See Verification Plan for the checks. It prints pass/fail per check and never prints a credential value, even on failure.

#### [MODIFY] `manifest.json`
- [ ] **TASK-19:** Set `minAppVersion` to `1.11.4`. `versions.json` is updated with the version bump at release time, not here.

## Verification Plan

### Automated Tests

`node scratch/test_secrets.js` checks:

1. Migration moves every plain credential in the table (all five AI providers, R2, ImgHippo, S3 id and key, WebDAV username and password, each custom header, legacy `r2ApiKey`) into the fake store under its stable id.
2. After migration, `JSON.stringify(settings)` contains none of the seeded values, and every id field is set.
3. A config that already has an id is left alone: its secret in the store is not rewritten and no plain field is added.
4. A different value already stored under a stable id is not overwritten: migration takes a suffixed id and the original secret is unchanged. The same value is reused.
5. Migration is idempotent: a second run changes nothing and reports no change.
6. A set id with no stored secret makes `resolveSecret` throw `SecretMissingError` with a message naming the id and containing no value; an unset id resolves to `''`.
7. `WebDAVProvider.upload` and the other providers return `{ success: false, error }` for a missing secret without calling `fetch` (fetch is replaced by a spy that fails the check if invoked).
8. `isCloudProviderConfigured` is false when a required secret is missing and true when all resolve.
9. Export without secrets keeps ids and omits `secretValues`; export with secrets includes values only in `secretValues`.
10. Importing a formatVersion 1 file and a plain `data.json` copy yields ids plus `secretValues`, and `changed` lists no values.
11. No check's failure output includes any seeded value (the script asserts its own output against the seeds).

Existing checks: there are no earlier `scratch/test_*.js` scripts in this repo. `npm run build` (type-check plus bundle) must pass.

### Manual Verification

Run with the `obsidian-plugin-testing` skill in a throwaway Obsidian instance and a throwaway vault. Use made-up credentials only.

1. Seed the throwaway vault's `data.json` with synthetic plain credentials for one AI provider, WebDAV, and a custom header. Load the plugin. Confirm `data.json` now has ids and none of the seeded values (search for them without printing them), and that the Secrets list in Obsidian shows the new `eagle-bridge-…` entries.
2. Open the settings tab. Each credential field shows a secret picker with the right secret chosen. Pick a different secret for one field and confirm `data.json` changes to that id.
3. With a WebDAV test server (or a local mock), run "Test connection", then paste an image and confirm the upload works.
4. Delete one in-use secret from Obsidian's Secrets list, then trigger an upload and an AI call. Each fails with the "secret is not set" message and no request reaches the server.
5. Export settings with and without "Include secret values". Confirm the first has `secretValues` and the second does not. Import each into a second throwaway vault and confirm the second needs its secrets re-entered while the first works.
6. Import a settings file exported by version 1.14.0 and confirm credentials are converted and `data.json` stays clean.
7. Disable and re-enable the plugin, and restart Obsidian. Settings and secrets persist.
