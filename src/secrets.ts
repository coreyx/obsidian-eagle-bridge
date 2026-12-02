// Credentials live in Obsidian's secret storage, not in data.json. The saved settings hold
// only the id of each secret, so a vault's `.obsidian` folder can be committed without
// leaking anything. Everything that has to know which settings are credentials (the
// migration, the resolvers, the settings tab, export and import) reads the table below, so
// a credential added later is one more row here.
//
// This file imports only types from Obsidian, so it can be bundled and run in plain Node
// by scratch/test_secrets.js.

import type { AiProviderConfig, AnyCloudProviderConfig, ResolvedAiProviderConfig, ResolvedCloudProviderConfig } from './types';

/** Where a credential's owner sits in the saved settings. */
export type CredentialScope = 'ai' | 'cloud' | 'legacy-r2';

/** One credential the plugin keeps: where it is saved and what its secret is called. */
export interface CredentialSpec {
	scope: CredentialScope;
	// The provider's key under `aiProviders` or `cloudProviders`; empty for the legacy R2 key,
	// which sits at the top level of the settings
	owner: string;
	// The field that used to hold the value in data.json
	plainField: string;
	// The field that now holds the id of the secret
	idField: string;
	// The id used when migration or import has to create the secret
	stableId: string;
	// Whether the provider cannot work without it. LM Studio and OpenAI-compatible servers may
	// run without a key, so theirs is optional.
	required: boolean;
}

/** Every credential saved as a single value. Custom upload headers are a map, handled apart. */
export const CREDENTIALS: readonly CredentialSpec[] = [
	{ scope: 'ai', owner: 'anthropic', plainField: 'apiKey', idField: 'apiKeySecret', stableId: 'eagle-bridge-ai-anthropic-api-key', required: true },
	{ scope: 'ai', owner: 'openai', plainField: 'apiKey', idField: 'apiKeySecret', stableId: 'eagle-bridge-ai-openai-api-key', required: true },
	{ scope: 'ai', owner: 'gemini', plainField: 'apiKey', idField: 'apiKeySecret', stableId: 'eagle-bridge-ai-gemini-api-key', required: true },
	{ scope: 'ai', owner: 'openai-compatible', plainField: 'apiKey', idField: 'apiKeySecret', stableId: 'eagle-bridge-ai-openai-compatible-api-key', required: false },
	{ scope: 'ai', owner: 'lmstudio', plainField: 'apiKey', idField: 'apiKeySecret', stableId: 'eagle-bridge-ai-lmstudio-api-key', required: false },
	{ scope: 'cloud', owner: 'r2', plainField: 'apiKey', idField: 'apiKeySecret', stableId: 'eagle-bridge-r2-api-key', required: true },
	{ scope: 'cloud', owner: 'imghippo', plainField: 'apiKey', idField: 'apiKeySecret', stableId: 'eagle-bridge-imghippo-api-key', required: true },
	{ scope: 'cloud', owner: 's3', plainField: 'accessKeyId', idField: 'accessKeyIdSecret', stableId: 'eagle-bridge-s3-access-key-id', required: true },
	{ scope: 'cloud', owner: 's3', plainField: 'secretAccessKey', idField: 'secretAccessKeySecret', stableId: 'eagle-bridge-s3-secret-access-key', required: true },
	{ scope: 'cloud', owner: 'webdav', plainField: 'username', idField: 'usernameSecret', stableId: 'eagle-bridge-webdav-username', required: true },
	{ scope: 'cloud', owner: 'webdav', plainField: 'password', idField: 'passwordSecret', stableId: 'eagle-bridge-webdav-password', required: true },
	{ scope: 'legacy-r2', owner: '', plainField: 'r2ApiKey', idField: 'r2ApiKeySecret', stableId: 'eagle-bridge-legacy-r2-api-key', required: false },
];

/** Prefix of the secret ids made for the custom upload provider's header values. */
export const CUSTOM_HEADER_ID_PREFIX = 'eagle-bridge-custom-header-';

/**
 * The secret id for a custom upload header. Obsidian only accepts lowercase letters, digits
 * and dashes in an id, so the header's name is flattened to that; the header keeps its own
 * name as the key of the settings map.
 */
export function customHeaderSecretId(headerName: string): string {
	const slug = headerName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
	return `${CUSTOM_HEADER_ID_PREFIX}${slug || 'header'}`;
}

/** The part of Obsidian's secret storage that reading needs. `app.secretStorage` fits it. */
export interface SecretReader {
	getSecret(id: string): string | null;
}

/** Reading and writing, for the migration and for import. `app.secretStorage` fits it. */
export interface SecretStore extends SecretReader {
	setSecret(id: string, secret: string): void;
}

/**
 * A credential whose id is set in the settings but has no value in secret storage, which
 * happens on a second computer until the secret is entered there. Callers show the message
 * as it is. It names the secret and says where to fix it, and never contains a value.
 */
export class SecretMissingError extends Error {
	constructor(public readonly secretId: string) {
		super(`The secret '${secretId}' is not set. Pick or create it in Settings → Eagle Bridge.`);
		this.name = 'SecretMissingError';
	}
}

/**
 * The value of the secret with the given id. An empty id means no credential was chosen and
 * gives an empty string, so providers that run without a key keep working. An id with
 * nothing behind it throws, so a request is never sent unauthenticated by accident.
 */
export function resolveSecret(reader: SecretReader, id: string | undefined): string {
	if (!id) return '';
	const value = reader.getSecret(id);
	if (value === null || value === '') throw new SecretMissingError(id);
	return value;
}

/**
 * An AI provider's settings with its API key filled in from secret storage. The result is
 * built for one use and thrown away; it is never saved. Throws SecretMissingError when a key
 * was chosen but has no value here.
 */
export function resolveAiConfig(reader: SecretReader, config: AiProviderConfig): ResolvedAiProviderConfig {
	const { apiKeySecret, ...rest } = config;
	return { ...rest, apiKey: resolveSecret(reader, apiKeySecret) };
}

/**
 * A cloud provider's settings with every credential filled in from secret storage, in a new
 * object, so the saved settings are never changed. Custom upload headers whose secret is not
 * chosen are left out rather than sent empty. Throws SecretMissingError when a credential was
 * chosen but has no value here.
 */
export function resolveCloudConfig(reader: SecretReader, config: AnyCloudProviderConfig): ResolvedCloudProviderConfig {
	switch (config.type) {
		case 'r2': {
			const { apiKeySecret, ...rest } = config;
			return { ...rest, apiKey: resolveSecret(reader, apiKeySecret) };
		}
		case 'imghippo': {
			const { apiKeySecret, ...rest } = config;
			return { ...rest, apiKey: resolveSecret(reader, apiKeySecret) };
		}
		case 's3': {
			const { accessKeyIdSecret, secretAccessKeySecret, ...rest } = config;
			return {
				...rest,
				accessKeyId: resolveSecret(reader, accessKeyIdSecret),
				secretAccessKey: resolveSecret(reader, secretAccessKeySecret),
			};
		}
		case 'webdav': {
			const { usernameSecret, passwordSecret, ...rest } = config;
			return {
				...rest,
				username: resolveSecret(reader, usernameSecret),
				password: resolveSecret(reader, passwordSecret),
			};
		}
		case 'custom': {
			const { headerSecrets, ...rest } = config;
			const headers: Record<string, string> = {};
			for (const [name, id] of Object.entries(headerSecrets ?? {})) {
				const value = resolveSecret(reader, id);
				if (value) headers[name] = value;
			}
			return { ...rest, headers };
		}
	}
}

type Json = Record<string, unknown>;

const isJson = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Puts `value` in secret storage under `preferredId` and returns the id it ended up under.
 * An id that already holds this same value is reused. One that holds a different value
 * belongs to something else, so it is never overwritten: the next free numbered id is used
 * (`-2`, `-3`, ...) instead.
 */
function storeUnderFreeId(store: SecretStore, preferredId: string, value: string): string {
	for (let attempt = 1; ; attempt++) {
		const id = attempt === 1 ? preferredId : `${preferredId}-${attempt}`;
		const existing = store.getSecret(id);
		if (existing === null || existing === '') {
			store.setSecret(id, value);
			return id;
		}
		if (existing === value) return id;
	}
}

/** The object in the saved settings that holds a credential, if the settings have it. */
function ownerOf(settings: Json, spec: CredentialSpec): Json | null {
	if (spec.scope === 'legacy-r2') return settings;
	const group = settings[spec.scope === 'ai' ? 'aiProviders' : 'cloudProviders'];
	const owner = isJson(group) ? group[spec.owner] : undefined;
	return isJson(owner) ? owner : null;
}

/**
 * Moves every credential that is still saved as plain text in `settings` into secret storage
 * and leaves its id in the settings, editing `settings` in place. Returns whether anything
 * changed, so the caller knows to save.
 *
 * For each credential with a value and no id, the value is stored under its stable id (see
 * storeUnderFreeId), the id is recorded, and the plain field is deleted. A credential that
 * already has an id keeps it: if that secret has a value it is not touched and any plain
 * leftover is just dropped; if the secret is empty, the leftover is stored there. After this
 * runs, the settings hold no credential value. Values are never logged.
 */
export function migrateSecrets(settings: Json, store: SecretStore): boolean {
	let changed = false;

	for (const spec of CREDENTIALS) {
		const owner = ownerOf(settings, spec);
		if (!owner || !(spec.plainField in owner)) continue;

		const plain = owner[spec.plainField];
		const currentId = typeof owner[spec.idField] === 'string' ? owner[spec.idField] as string : '';
		if (typeof plain === 'string' && plain !== '') {
			if (currentId === '') {
				owner[spec.idField] = storeUnderFreeId(store, spec.stableId, plain);
			} else {
				const stored = store.getSecret(currentId);
				if (stored === null || stored === '') store.setSecret(currentId, plain);
			}
		}
		delete owner[spec.plainField];
		changed = true;
	}

	const cloud = settings.cloudProviders;
	const custom = isJson(cloud) && isJson(cloud.custom) ? cloud.custom : null;
	if (custom && 'headers' in custom) {
		const headerSecrets: Record<string, string> = isJson(custom.headerSecrets)
			? { ...custom.headerSecrets as Record<string, string> }
			: {};
		if (isJson(custom.headers)) {
			for (const [name, value] of Object.entries(custom.headers)) {
				if (typeof value !== 'string' || value === '') continue;
				const currentId = headerSecrets[name] ?? '';
				if (currentId === '') {
					headerSecrets[name] = storeUnderFreeId(store, customHeaderSecretId(name), value);
				} else {
					const stored = store.getSecret(currentId);
					if (stored === null || stored === '') store.setSecret(currentId, value);
				}
			}
		}
		custom.headerSecrets = headerSecrets;
		delete custom.headers;
		changed = true;
	}

	return changed;
}

/**
 * Every secret id the settings point at, without repeats: each credential's id and the ids of
 * the custom upload headers. Export uses this to know which secrets to read, and import to
 * know which to write.
 */
export function collectSecretIds(settings: Json): string[] {
	const ids = new Set<string>();
	for (const spec of CREDENTIALS) {
		const owner = ownerOf(settings, spec);
		const id = owner ? owner[spec.idField] : undefined;
		if (typeof id === 'string' && id !== '') ids.add(id);
	}
	const cloud = settings.cloudProviders;
	const custom = isJson(cloud) && isJson(cloud.custom) ? cloud.custom : null;
	if (custom && isJson(custom.headerSecrets)) {
		for (const id of Object.values(custom.headerSecrets)) {
			if (typeof id === 'string' && id !== '') ids.add(id);
		}
	}
	return [...ids];
}

/** Whether `id` is one Obsidian accepts for a secret: lowercase letters, digits and dashes. */
export function isValidSecretId(id: string): boolean {
	return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id);
}
