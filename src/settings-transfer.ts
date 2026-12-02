import { SecretReader, collectSecretIds, isValidSecretId, migrateSecrets } from './secrets';
import { CMDSPACEEagleSettings, DEFAULT_SETTINGS } from './types';

// Exporting the settings to a file and importing them again, as a backup or to carry a setup
// to another vault or computer. Nothing here touches Obsidian, so it can be tested on its own.

export const SETTINGS_EXPORT_FORMAT = 'eagle-bridge-settings';

export interface SettingsExportFile {
	format: typeof SETTINGS_EXPORT_FORMAT;
	// 1 held passwords and API keys inside `settings`. 2 keeps only secret ids there and puts
	// the values, when they are included at all, in `secretValues`. Both can be imported.
	formatVersion: 2;
	pluginVersion: string;
	exportedAt: string;
	// False when passwords and API keys were left out
	includesSecrets: boolean;
	settings: Record<string, unknown>;
	// Secret id -> value, only when the export was asked to include secrets
	secretValues?: Record<string, string>;
}

/** What importing a file would do, worked out before anything is changed. */
export interface SettingsImportPlan {
	// The settings as they would be after the import
	settings: CMDSPACEEagleSettings;
	// Each value that would change, as a dotted path such as "cloudProviders.webdav.serverUrl"
	changed: string[];
	// Entries in the file that are not settings this version has, or hold the wrong kind of value
	ignored: string[];
	// Whether the file carries any password or API key
	includesSecrets: boolean;
	// The secrets the file carries, by id, to be written to secret storage if the import goes ahead
	secretValues: Record<string, string>;
	// Those of them that already exist here with a different value and would be replaced.
	// Ids only: values are never listed.
	overwrittenSecrets: string[];
	pluginVersion: string | null;
	exportedAt: string | null;
}

type Json = Record<string, unknown>;

const isPlainObject = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Whether a setting is the id of a secret, not a credential itself: a field whose name ends
 * in "Secret", or the custom upload provider's map of header names to ids. Ids are only names,
 * so they are always exported; without them a restored setup would not know which secrets to use.
 */
function isSecretIdSettingName(name: string): boolean {
	return /Secret$/.test(name) || name === 'headerSecrets';
}

/**
 * Whether a setting holds a credential value, going by its name: anything called a key,
 * secret, password or token, and the old custom upload headers, which usually carry one. The
 * settings no longer save credentials, so this is a safety net: a credential added later
 * under a plain field is still left out of exports without anyone remembering to list it here.
 */
export function isSecretSettingName(name: string): boolean {
	if (isSecretIdSettingName(name)) return false;
	return /key|secret|password|token/i.test(name) || name === 'headers';
}

function withoutSecrets(value: unknown): unknown {
	if (!isPlainObject(value)) return value;
	const result: Json = {};
	for (const [key, child] of Object.entries(value)) {
		if (isSecretSettingName(key)) continue;
		// Ids are kept whole. The keys inside the header map are header names, and a name such
		// as "X-Upload-Token" would otherwise look like a credential and be dropped.
		result[key] = isSecretIdSettingName(key) ? child : withoutSecrets(child);
	}
	return result;
}

/**
 * The file written by an export. Only settings this version knows are included. The settings
 * carry secret ids only. With `includeSecrets`, the values of the secrets they point at are
 * read from `reader` and written beside them; a secret with no value on this computer is left
 * out rather than exported empty.
 */
export function buildSettingsExport(
	settings: CMDSPACEEagleSettings,
	pluginVersion: string,
	includeSecrets: boolean,
	reader: SecretReader,
	now: Date = new Date()
): SettingsExportFile {
	const known: Json = {};
	for (const key of Object.keys(DEFAULT_SETTINGS)) {
		known[key] = (settings as unknown as Json)[key];
	}
	// A copy, so the caller's settings are never touched
	const copy = JSON.parse(JSON.stringify(known)) as Json;
	const exported = withoutSecrets(copy) as Json;

	const secretValues: Record<string, string> = {};
	if (includeSecrets) {
		for (const id of collectSecretIds(exported)) {
			const value = reader.getSecret(id);
			if (value !== null && value !== '') secretValues[id] = value;
		}
	}
	const carriesSecrets = Object.keys(secretValues).length > 0;
	return {
		format: SETTINGS_EXPORT_FORMAT,
		formatVersion: 2,
		pluginVersion,
		exportedAt: now.toISOString(),
		includesSecrets: carriesSecrets,
		settings: exported,
		...(carriesSecrets ? { secretValues } : {}),
	};
}

export function settingsExportFileName(now: Date = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `eagle-bridge-settings-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

// Whether a value from a file is the same kind of thing as the setting it would replace
function sameKind(incoming: unknown, existing: unknown): boolean {
	if (Array.isArray(existing)) return Array.isArray(incoming);
	if (isPlainObject(existing)) return isPlainObject(incoming);
	return typeof incoming === typeof existing && !Array.isArray(incoming) && incoming !== null;
}

/**
 * `incoming` laid over `existing`. Objects are merged key by key, so a value the file leaves
 * out, such as a password, keeps what is already there. Lists and credentials' header sets
 * are replaced whole. `known`, when given, limits the keys to those it has.
 */
function mergeOver(existing: Json, incoming: Json, known: Json | null, path: string, ignored: string[]): Json {
	const result: Json = { ...existing };
	for (const [key, value] of Object.entries(incoming)) {
		const here = path ? `${path}.${key}` : key;
		if (known && !(key in known)) {
			ignored.push(here);
			continue;
		}
		const current = existing[key];
		const template = known ? known[key] : current;
		if (template !== undefined && !sameKind(value, template)) {
			ignored.push(here);
			continue;
		}
		// A top-level setting that is a map with built-in names (the cloud and AI providers)
		// only takes those names; anything deeper is merged as it comes
		const names = path === '' && isPlainObject(template) && Object.keys(template).length > 0 ? template : null;
		result[key] = isPlainObject(value) && isPlainObject(current) && key !== 'headers' && key !== 'headerSecrets'
			? mergeOver(current, value, names, here, ignored)
			: value;
	}
	return result;
}

function listChanges(before: unknown, after: unknown, path: string, changed: string[]): void {
	if (isPlainObject(before) && isPlainObject(after) && !path.endsWith('.headers') && !path.endsWith('.headerSecrets')) {
		for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
			listChanges(before[key], after[key], path ? `${path}.${key}` : key, changed);
		}
		return;
	}
	if (JSON.stringify(before) !== JSON.stringify(after)) changed.push(path);
}

/**
 * Reads an exported settings file, or a plain copy of the plugin's data.json, and works out
 * what importing it over `current` would do. Throws an Error with a message for the user
 * when the text is not such a file.
 */
export function planSettingsImport(text: string, current: CMDSPACEEagleSettings, reader: SecretReader): SettingsImportPlan {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text.replace(/^﻿/, ''));
	} catch {
		throw new Error('This is not a settings file: it could not be read as JSON.');
	}
	if (!isPlainObject(parsed)) {
		throw new Error('This is not an Eagle Bridge settings file.');
	}

	let source: Json;
	let pluginVersion: string | null = null;
	let exportedAt: string | null = null;
	let fileSecretValues: unknown;
	if (parsed.format === SETTINGS_EXPORT_FORMAT) {
		if (!isPlainObject(parsed.settings)) {
			throw new Error('This settings file is damaged: it has no settings in it.');
		}
		source = parsed.settings;
		fileSecretValues = parsed.secretValues;
		pluginVersion = typeof parsed.pluginVersion === 'string' ? parsed.pluginVersion : null;
		exportedAt = typeof parsed.exportedAt === 'string' ? parsed.exportedAt : null;
	} else if (Object.keys(parsed).some(key => key in DEFAULT_SETTINGS)) {
		// A copy of data.json has the settings at the top level
		source = parsed;
	} else {
		throw new Error('This is not an Eagle Bridge settings file.');
	}

	const ignored: string[] = [];

	// A file from an earlier version, or a copy of data.json, holds passwords and API keys in
	// plain text. Run it through the same migration as startup, into a scratch store, so they
	// arrive as ids plus values in `secretValues` like a current file's do.
	const secretValues: Record<string, string> = {};
	const scratch = {
		getSecret: (id: string) => (id in secretValues ? secretValues[id] : null),
		setSecret: (id: string, value: string) => { secretValues[id] = value; },
	};
	migrateSecrets(source, scratch);

	// A current file lists its secrets' values beside the settings. Only well-formed entries
	// are taken: setSecret refuses an id with other characters, and a value must be text.
	if (isPlainObject(fileSecretValues)) {
		for (const [id, value] of Object.entries(fileSecretValues)) {
			if (typeof value === 'string' && value !== '' && isValidSecretId(id)) {
				secretValues[id] = value;
			} else {
				ignored.push(`secretValues.${id}`);
			}
		}
	}
	const overwrittenSecrets = Object.keys(secretValues).filter(id => {
		const existing = reader.getSecret(id);
		return existing !== null && existing !== '' && existing !== secretValues[id];
	});

	const before = JSON.parse(JSON.stringify(current)) as Json;
	const after = mergeOver(before, source, DEFAULT_SETTINGS as unknown as Json, '', ignored);
	const changed: string[] = [];
	listChanges(before, after, '', changed);

	return {
		settings: after as unknown as CMDSPACEEagleSettings,
		changed,
		ignored,
		includesSecrets: Object.keys(secretValues).length > 0,
		secretValues,
		overwrittenSecrets,
		pluginVersion,
		exportedAt,
	};
}

/** Whether version `a` is newer than version `b`, comparing dotted numbers. */
export function isNewerVersion(a: string, b: string): boolean {
	const parts = (version: string) => version.split('.').map(part => parseInt(part, 10) || 0);
	const [x, y] = [parts(a), parts(b)];
	for (let i = 0; i < Math.max(x.length, y.length); i++) {
		if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
	}
	return false;
}
