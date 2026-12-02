// Regression checks for moving credentials into Obsidian's secret storage.
// Run from the repository root: node scratch/test_secrets.js
//
// The modules under test are bundled with esbuild into the system temp directory and run
// against a fake in-memory secret store. Every credential here is an obviously synthetic
// seed. Nothing in this script prints a credential value, even when a check fails; the last
// check proves it by searching the script's own output for every seed.

const esbuild = require('esbuild');
const os = require('os');
const path = require('path');
const fs = require('fs');

const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eagle-bridge-secrets-'));

// The plugin imports `requestUrl` from Obsidian, which does not exist outside the app. This
// stand-in counts every request a provider tries to make, so a check can prove none was sent.
const stubFile = path.join(outDir, 'obsidian-stub.cjs');
fs.writeFileSync(stubFile, `
	exports.requestUrl = async () => { globalThis.__requestCount++; return { status: 200, text: '', json: {}, headers: {} }; };
`);
globalThis.__requestCount = 0;
// Providers also call window.fetch directly
globalThis.window = { fetch: async () => { globalThis.__requestCount++; return { ok: true, status: 200, json: async () => ({}), text: async () => '' }; } };

/** Bundles a source file to CommonJS in the temp directory and loads it. */
function load(entry) {
	const outfile = path.join(outDir, path.basename(entry, '.ts') + '.cjs');
	esbuild.buildSync({
		entryPoints: [path.join(__dirname, '..', entry)],
		bundle: true,
		format: 'cjs',
		platform: 'node',
		outfile,
		alias: { obsidian: stubFile },
		logLevel: 'error',
	});
	return require(outfile);
}

const output = [];
let failures = 0;

/** Runs one check and prints its name with PASS or FAIL. Never prints a value. */
function check(name, fn) {
	let ok = false;
	try { ok = fn() === true; } catch { ok = false; }
	if (!ok) failures++;
	const line = `${ok ? 'PASS' : 'FAIL'}  ${name}`;
	output.push(line);
	console.log(line);
}

/** An in-memory stand-in for app.secretStorage. */
function fakeStore(initial = {}) {
	const data = { ...initial };
	return {
		data,
		getSecret: id => (id in data ? data[id] : null),
		setSecret: (id, value) => { data[id] = value; },
	};
}

// Every credential gets its own synthetic seed, so a leak of any one is detectable
const SEEDS = {
	anthropic: 'seed-ai-anthropic-0001',
	openai: 'seed-ai-openai-0002',
	gemini: 'seed-ai-gemini-0003',
	compat: 'seed-ai-compat-0004',
	lmstudio: 'seed-ai-lmstudio-0005',
	r2: 'seed-cloud-r2-0006',
	imghippo: 'seed-cloud-imghippo-0007',
	s3id: 'seed-cloud-s3-id-0008',
	s3key: 'seed-cloud-s3-key-0009',
	davUser: 'seed-cloud-dav-user-0010',
	davPass: 'seed-cloud-dav-pass-0011',
	header: 'seed-cloud-header-0012',
	legacyR2: 'seed-legacy-r2-0013',
};

/** Saved settings as an older version wrote them: every credential in plain text. */
function plainSettings() {
	return {
		r2ApiKey: SEEDS.legacyR2,
		aiProviders: {
			anthropic: { apiKey: SEEDS.anthropic, model: 'm' },
			openai: { apiKey: SEEDS.openai, model: 'm' },
			gemini: { apiKey: SEEDS.gemini, model: 'm' },
			'openai-compatible': { apiKey: SEEDS.compat, model: 'm', baseUrl: 'https://llm.example.com/v1' },
			lmstudio: { apiKey: SEEDS.lmstudio, model: 'm', baseUrl: 'http://localhost:1234/v1' },
		},
		cloudProviders: {
			r2: { type: 'r2', enabled: true, name: 'R2', workerUrl: 'https://r2.example.com', apiKey: SEEDS.r2, publicUrl: '' },
			s3: { type: 's3', enabled: true, name: 'S3', endpoint: 'https://s3.example.com', region: 'r', bucket: 'b', accessKeyId: SEEDS.s3id, secretAccessKey: SEEDS.s3key, publicUrl: '' },
			webdav: { type: 'webdav', enabled: true, name: 'DAV', serverUrl: 'https://dav.example.com', username: SEEDS.davUser, password: SEEDS.davPass, uploadPath: '/', publicUrl: '', disableShareLinkConversion: false },
			imghippo: { type: 'imghippo', enabled: true, name: 'Hippo', apiKey: SEEDS.imghippo },
			custom: { type: 'custom', enabled: true, name: 'Custom', uploadUrl: 'https://up.example.com', headers: { 'X-Upload-Token': SEEDS.header }, publicUrl: '' },
		},
	};
}

const secrets = load('src/secrets.ts');
const seedValues = Object.values(SEEDS);
const containsSeed = text => seedValues.some(seed => text.includes(seed));

// ── Migration ────────────────────────────────────────────────────────────────

{
	const settings = plainSettings();
	const store = fakeStore();
	const changed = secrets.migrateSecrets(settings, store);

	check('migration reports a change when plain credentials were present', () => changed === true);

	check('migration stores every credential under its stable id', () =>
		store.data['eagle-bridge-ai-anthropic-api-key'] === SEEDS.anthropic
		&& store.data['eagle-bridge-ai-openai-api-key'] === SEEDS.openai
		&& store.data['eagle-bridge-ai-gemini-api-key'] === SEEDS.gemini
		&& store.data['eagle-bridge-ai-openai-compatible-api-key'] === SEEDS.compat
		&& store.data['eagle-bridge-ai-lmstudio-api-key'] === SEEDS.lmstudio
		&& store.data['eagle-bridge-r2-api-key'] === SEEDS.r2
		&& store.data['eagle-bridge-imghippo-api-key'] === SEEDS.imghippo
		&& store.data['eagle-bridge-s3-access-key-id'] === SEEDS.s3id
		&& store.data['eagle-bridge-s3-secret-access-key'] === SEEDS.s3key
		&& store.data['eagle-bridge-webdav-username'] === SEEDS.davUser
		&& store.data['eagle-bridge-webdav-password'] === SEEDS.davPass
		&& store.data['eagle-bridge-legacy-r2-api-key'] === SEEDS.legacyR2
		&& store.data[secrets.customHeaderSecretId('X-Upload-Token')] === SEEDS.header);

	check('migrated settings contain no credential value', () => !containsSeed(JSON.stringify(settings)));

	check('migrated settings record an id for every credential', () =>
		settings.r2ApiKeySecret === 'eagle-bridge-legacy-r2-api-key'
		&& settings.aiProviders.anthropic.apiKeySecret === 'eagle-bridge-ai-anthropic-api-key'
		&& settings.aiProviders.lmstudio.apiKeySecret === 'eagle-bridge-ai-lmstudio-api-key'
		&& settings.cloudProviders.r2.apiKeySecret === 'eagle-bridge-r2-api-key'
		&& settings.cloudProviders.s3.accessKeyIdSecret === 'eagle-bridge-s3-access-key-id'
		&& settings.cloudProviders.s3.secretAccessKeySecret === 'eagle-bridge-s3-secret-access-key'
		&& settings.cloudProviders.webdav.usernameSecret === 'eagle-bridge-webdav-username'
		&& settings.cloudProviders.webdav.passwordSecret === 'eagle-bridge-webdav-password'
		&& settings.cloudProviders.imghippo.apiKeySecret === 'eagle-bridge-imghippo-api-key'
		&& settings.cloudProviders.custom.headerSecrets['X-Upload-Token'] === 'eagle-bridge-custom-header-x-upload-token'
		&& !('headers' in settings.cloudProviders.custom));

	check('migration is idempotent: a second run changes nothing', () => {
		const before = JSON.stringify(settings);
		const storeBefore = JSON.stringify(store.data);
		return secrets.migrateSecrets(settings, store) === false
			&& JSON.stringify(settings) === before
			&& JSON.stringify(store.data) === storeBefore;
	});
}

{
	// A config that already has an id is left alone, even when a plain leftover disagrees
	const settings = plainSettings();
	settings.cloudProviders.webdav.passwordSecret = 'my-own-secret';
	const store = fakeStore({ 'my-own-secret': 'seed-existing-secret-9999' });
	secrets.migrateSecrets(settings, store);
	check('an existing secret id is kept and its secret is not rewritten', () =>
		settings.cloudProviders.webdav.passwordSecret === 'my-own-secret'
		&& store.data['my-own-secret'] === 'seed-existing-secret-9999'
		&& store.data['eagle-bridge-webdav-password'] === undefined);
	check('a plain leftover beside an existing id is removed from the settings', () =>
		!containsSeed(JSON.stringify(settings)));
}

{
	// A different value already stored under a stable id belongs to something else
	const settings = plainSettings();
	const store = fakeStore({ 'eagle-bridge-webdav-password': 'seed-someone-else-8888' });
	secrets.migrateSecrets(settings, store);
	check('a different value under a stable id is not overwritten', () =>
		store.data['eagle-bridge-webdav-password'] === 'seed-someone-else-8888'
		&& settings.cloudProviders.webdav.passwordSecret === 'eagle-bridge-webdav-password-2'
		&& store.data['eagle-bridge-webdav-password-2'] === SEEDS.davPass);

	const same = plainSettings();
	const sameStore = fakeStore({ 'eagle-bridge-webdav-password': SEEDS.davPass });
	secrets.migrateSecrets(same, sameStore);
	check('the same value already under a stable id is reused', () =>
		same.cloudProviders.webdav.passwordSecret === 'eagle-bridge-webdav-password'
		&& sameStore.data['eagle-bridge-webdav-password-2'] === undefined);
}

check('migration tolerates settings with no providers', () => {
	const store = fakeStore();
	return secrets.migrateSecrets({}, store) === false
		&& secrets.migrateSecrets({ aiProviders: {}, cloudProviders: {} }, store) === false;
});

// ── Resolving ────────────────────────────────────────────────────────────────

{
	const reader = fakeStore({ 'id-set': 'seed-resolve-7777' });
	check('an unset id resolves to an empty string', () =>
		secrets.resolveSecret(reader, '') === '' && secrets.resolveSecret(reader, undefined) === '');
	check('a set id resolves to its value', () => secrets.resolveSecret(reader, 'id-set') === 'seed-resolve-7777');
	check('a set id with no secret throws a clear error naming the id and no value', () => {
		try {
			secrets.resolveSecret(reader, 'id-gone');
			return false;
		} catch (error) {
			return error instanceof secrets.SecretMissingError
				&& error.message.includes('id-gone')
				&& !error.message.includes('seed-');
		}
	});
}

// ── Cloud providers ──────────────────────────────────────────────────────────

const cloud = load('src/cloud-providers.ts');

/** Saved cloud provider configs, each pointing at secrets named in `ids`. */
function cloudConfigs(ids) {
	return {
		r2: { type: 'r2', enabled: true, name: 'R2', workerUrl: 'https://r2.example.com', apiKeySecret: ids.r2, publicUrl: 'https://cdn.example.com' },
		s3: { type: 's3', enabled: true, name: 'S3', endpoint: 'https://s3.example.com', region: 'r', bucket: 'b', accessKeyIdSecret: ids.s3id, secretAccessKeySecret: ids.s3key, publicUrl: '' },
		webdav: { type: 'webdav', enabled: true, name: 'DAV', serverUrl: 'https://dav.example.com', usernameSecret: ids.davUser, passwordSecret: ids.davPass, uploadPath: '/', publicUrl: '', disableShareLinkConversion: false },
		imghippo: { type: 'imghippo', enabled: true, name: 'Hippo', apiKeySecret: ids.imghippo },
		custom: { type: 'custom', enabled: true, name: 'Custom', uploadUrl: 'https://up.example.com', headerSecrets: { 'X-Upload-Token': ids.header }, publicUrl: '' },
	};
}

{
	const ids = { r2: 'c-r2', s3id: 'c-s3id', s3key: 'c-s3key', davUser: 'c-user', davPass: 'c-pass', imghippo: 'c-hippo', header: 'c-header' };
	const present = fakeStore(Object.fromEntries(Object.values(ids).map(id => [id, `seed-cloud-present-${id}`])));
	const absent = fakeStore();
	const configs = cloudConfigs(ids);

	check('a provider counts as configured when every required secret has a value', () =>
		Object.values(configs).every(config => cloud.isCloudProviderConfigured(config, present)));

	check('a provider does not count as configured when a required secret has no value', () =>
		['r2', 's3', 'webdav', 'imghippo'].every(type => !cloud.isCloudProviderConfigured(configs[type], absent)));

	check('a provider does not count as configured when no secret was chosen', () =>
		!cloud.isCloudProviderConfigured(cloudConfigs({ r2: '', s3id: '', s3key: '', davUser: '', davPass: '', imghippo: '', header: '' }).webdav, present));

	check('a provider with chosen secrets counts as set up even where they have no value', () =>
		['r2', 's3', 'webdav', 'imghippo'].every(type => cloud.isCloudProviderSetUp(configs[type]) === true)
		&& cloud.isCloudProviderSetUp(cloudConfigs({ r2: '', s3id: '', s3key: '', davUser: '', davPass: '', imghippo: '', header: '' }).r2) === false);

	check('a custom provider needs only its upload address', () =>
		cloud.isCloudProviderConfigured(configs.custom, absent) === true);

	const pending = [];
	for (const type of ['r2', 's3', 'webdav', 'imghippo', 'custom']) {
		const before = globalThis.__requestCount;
		pending.push(cloud.createCloudProvider(configs[type], absent).upload('unused.png', 'unused.png', 'image/png').then(result => {
			const ok = result.success === false
				&& /is not set/.test(result.error)
				&& globalThis.__requestCount === before;
			check(`missing secret: ${type} upload fails before any request`, () => ok);
			check(`missing secret: ${type} error holds no credential value`, () => !containsSeed(result.error));
		}));
	}
	globalThis.__pendingChecks = Promise.all(pending);
}

// ── Legacy R2 upload through the Eagle API client ────────────────────────────

{
	const api = load('src/api.ts');
	const settings = {
		eagleApiBaseUrl: 'http://localhost:41595',
		connectionTimeout: 1000,
		r2WorkerUrl: 'https://r2.example.com',
		r2ApiKeySecret: 'legacy-r2-id',
		r2PublicUrl: 'https://cdn.example.com',
	};
	const client = new api.EagleApiService(settings, fakeStore());
	const before = globalThis.__requestCount;
	const legacy = Promise.all([
		client.uploadToR2({ id: 'item1', name: 'a.png', tags: [] }),
		client.testR2Connection(),
	]).then(([upload, connected]) => {
		check('legacy R2 upload with a missing secret fails with the secret named and sends no request', () =>
			upload.success === false && /legacy-r2-id/.test(upload.error) && globalThis.__requestCount === before);
		check('legacy R2 connection test with a missing secret reports not connected and sends no request', () =>
			connected === false && globalThis.__requestCount === before);
	});
	globalThis.__pendingChecks = Promise.all([globalThis.__pendingChecks, legacy]);
}

// ── AI providers ─────────────────────────────────────────────────────────────

{
	const ai = load('src/ai-providers.ts');
	const missing = [
		['anthropic', { apiKeySecret: 'ai-gone', model: 'm' }],
		['openai', { apiKeySecret: 'ai-gone', model: 'm' }],
		['gemini', { apiKeySecret: 'ai-gone', model: 'm' }],
		['openai-compatible', { apiKeySecret: 'ai-gone', model: 'm', baseUrl: 'https://llm.example.com/v1' }],
		['lmstudio', { apiKeySecret: 'ai-gone', model: 'm', baseUrl: 'http://localhost:1234/v1' }],
	];
	const aiChecks = missing.map(([provider, config]) => {
		const before = globalThis.__requestCount;
		return ai.listAiModels(provider, config, fakeStore()).then(
			() => check(`missing AI key: ${provider} does not proceed`, () => false),
			error => {
				check(`missing AI key: ${provider} stops with the secret named and sends no request`, () =>
					error instanceof ai.AiError && /ai-gone/.test(error.message) && globalThis.__requestCount === before);
			}
		);
	});
	globalThis.__pendingChecks = Promise.all([globalThis.__pendingChecks, ...aiChecks]);
}

// ── Export and import ────────────────────────────────────────────────────────

{
	const transfer = load('src/settings-transfer.ts');
	const { DEFAULT_SETTINGS } = load('src/types.ts');
	const fresh = () => JSON.parse(JSON.stringify(DEFAULT_SETTINGS));

	// Settings as the current version saves them: ids only, with the values in a store
	const current = fresh();
	current.aiProviders.anthropic.apiKeySecret = 'eagle-bridge-ai-anthropic-api-key';
	current.cloudProviders.webdav.usernameSecret = 'eagle-bridge-webdav-username';
	current.cloudProviders.webdav.passwordSecret = 'eagle-bridge-webdav-password';
	current.cloudProviders.custom.headerSecrets = { 'X-Upload-Token': 'eagle-bridge-custom-header-x-upload-token' };
	const holding = () => fakeStore({
		'eagle-bridge-ai-anthropic-api-key': SEEDS.anthropic,
		'eagle-bridge-webdav-username': SEEDS.davUser,
		'eagle-bridge-webdav-password': SEEDS.davPass,
		'eagle-bridge-custom-header-x-upload-token': SEEDS.header,
	});

	const withoutValues = transfer.buildSettingsExport(current, '0.0.0', false, holding());
	check('an export without secrets keeps the secret ids and carries no values', () =>
		withoutValues.formatVersion === 2
		&& withoutValues.includesSecrets === false
		&& withoutValues.secretValues === undefined
		&& withoutValues.settings.cloudProviders.webdav.passwordSecret === 'eagle-bridge-webdav-password'
		&& withoutValues.settings.cloudProviders.custom.headerSecrets['X-Upload-Token'] === 'eagle-bridge-custom-header-x-upload-token'
		&& !containsSeed(JSON.stringify(withoutValues)));

	const withValues = transfer.buildSettingsExport(current, '0.0.0', true, holding());
	check('an export with secrets puts values in secretValues only, never in the settings', () =>
		withValues.includesSecrets === true
		&& withValues.secretValues['eagle-bridge-webdav-password'] === SEEDS.davPass
		&& withValues.secretValues['eagle-bridge-custom-header-x-upload-token'] === SEEDS.header
		&& Object.keys(withValues.secretValues).length === 4
		&& !containsSeed(JSON.stringify(withValues.settings)));

	check('an export leaves out a secret that has no value on this computer', () => {
		const partial = transfer.buildSettingsExport(current, '0.0.0', true, fakeStore({ 'eagle-bridge-webdav-password': SEEDS.davPass }));
		return JSON.stringify(Object.keys(partial.secretValues)) === '["eagle-bridge-webdav-password"]';
	});

	// A file from this version, brought into a computer whose store holds a different value
	const target = fresh();
	const elsewhere = fakeStore({ 'eagle-bridge-webdav-password': 'seed-other-computer-6666' });
	const plan = transfer.planSettingsImport(JSON.stringify(withValues), target, elsewhere);
	check('importing a current file returns its ids in the settings and its values apart', () =>
		plan.settings.cloudProviders.webdav.passwordSecret === 'eagle-bridge-webdav-password'
		&& plan.secretValues['eagle-bridge-webdav-password'] === SEEDS.davPass
		&& plan.includesSecrets === true
		&& !containsSeed(JSON.stringify(plan.settings)));
	check('an import names the secrets it would replace, by id only', () =>
		JSON.stringify(plan.overwrittenSecrets) === '["eagle-bridge-webdav-password"]'
		&& !containsSeed(JSON.stringify(plan.overwrittenSecrets))
		&& !JSON.stringify(plan).includes('seed-other-computer'));
	check('an import lists changed settings without any value', () =>
		plan.changed.includes('cloudProviders.webdav.passwordSecret') && !containsSeed(plan.changed.join('\n')));

	// A file from 1.14.0 and earlier, and a plain copy of data.json, hold values in the settings
	const legacy = plainSettings();
	const legacyFile = JSON.stringify({ format: 'eagle-bridge-settings', formatVersion: 1, pluginVersion: '1.14.0', exportedAt: '2026-01-01T00:00:00.000Z', includesSecrets: true, settings: legacy });
	for (const [label, text] of [['a version 1 file', legacyFile], ['a plain data.json copy', JSON.stringify(plainSettings())]]) {
		const legacyPlan = transfer.planSettingsImport(text, fresh(), fakeStore());
		check(`importing ${label} converts its credentials to ids plus values`, () =>
			legacyPlan.secretValues['eagle-bridge-webdav-password'] === SEEDS.davPass
			&& legacyPlan.secretValues['eagle-bridge-ai-anthropic-api-key'] === SEEDS.anthropic
			&& legacyPlan.secretValues['eagle-bridge-s3-secret-access-key'] === SEEDS.s3key
			&& legacyPlan.secretValues['eagle-bridge-custom-header-x-upload-token'] === SEEDS.header
			&& legacyPlan.secretValues['eagle-bridge-legacy-r2-api-key'] === SEEDS.legacyR2
			&& legacyPlan.settings.cloudProviders.webdav.passwordSecret === 'eagle-bridge-webdav-password'
			&& legacyPlan.settings.r2ApiKeySecret === 'eagle-bridge-legacy-r2-api-key'
			&& !containsSeed(JSON.stringify(legacyPlan.settings))
			&& !containsSeed(legacyPlan.changed.join('\n') + legacyPlan.ignored.join('\n')));
	}

	check('an import without values leaves the ids and asks for no secrets', () => {
		const idsOnly = transfer.planSettingsImport(JSON.stringify(withoutValues), fresh(), fakeStore());
		return idsOnly.includesSecrets === false
			&& Object.keys(idsOnly.secretValues).length === 0
			&& idsOnly.settings.cloudProviders.webdav.passwordSecret === 'eagle-bridge-webdav-password';
	});

	check('an import ignores a secret entry with an id Obsidian would refuse', () => {
		const file = JSON.parse(JSON.stringify(withValues));
		file.secretValues['Not Valid!'] = 'seed-invalid-5555';
		const guarded = transfer.planSettingsImport(JSON.stringify(file), fresh(), fakeStore());
		return !('Not Valid!' in guarded.secretValues)
			&& guarded.ignored.length === 1
			&& !guarded.ignored.join('').includes('seed-invalid');
	});

	check('an import replaces the custom headers whole, so a removed header is gone', () => {
		const base = fresh();
		base.cloudProviders.custom.headerSecrets = { 'X-Old': 'old-id' };
		const swapped = transfer.planSettingsImport(JSON.stringify(withoutValues), base, fakeStore());
		return JSON.stringify(Object.keys(swapped.settings.cloudProviders.custom.headerSecrets)) === '["X-Upload-Token"]';
	});
}

// ── Finish ───────────────────────────────────────────────────────────────────

// Waits for the upload checks above, then runs last so it covers everything printed
(globalThis.__pendingChecks || Promise.resolve()).then(() => {
	check('no credential value appears in this script\'s output', () => !containsSeed(output.join('\n')));

	fs.rmSync(outDir, { recursive: true, force: true });
	console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
	process.exit(failures === 0 ? 0 : 1);
});
