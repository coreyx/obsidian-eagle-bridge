// Credentials live in Obsidian's secret storage, not in data.json. The saved settings hold
// only the id of each secret, so a vault's `.obsidian` folder can be committed without
// leaking anything. Everything that has to know which settings are credentials (the
// migration, the resolvers, the settings tab, export and import) reads the table below, so
// a credential added later is one more row here.
//
// This file imports only types from Obsidian, so it can be bundled and run in plain Node
// by scratch/test_secrets.js.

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
