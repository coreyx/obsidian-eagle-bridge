import { App, FuzzySuggestModal, Modal, PluginSettingTab, SecretComponent, Setting, Notice } from 'obsidian';
import { promises } from 'fs';
import CMDSPACELinkEagle from './main';
import { EagleApiService } from './api';
import { WebDAVProvider, isCloudProviderConfigured } from './cloud-providers';
import { getMetadataCardRows } from './metadata-card';
import { SettingsImportPlan, buildSettingsExport, isNewerVersion, planSettingsImport, settingsExportFileName } from './settings-transfer';
import { SecretMissingError, resolveCloudConfig, resolveSecret } from './secrets';
import { AI_MAX_TAGS_LIMIT, AI_PROVIDER_LABELS, LM_STUDIO_DEFAULT_URL, detectLmStudio, listAiModels, resolveAiTagLimits, resolveNewTagFormat } from './ai-providers';
import { 
	CloudProviderType, 
	ImagePasteBehavior,
	BacklinkMode,
	EagleLinkPasteMode,
	EagleCustomUrlFormat,
	CanvasNodeType,
	AiProviderType,
	AiEffort,
	AiNewTagFormat,
	DEFAULT_AI_HINT_TEMPLATES,
	EagleItemLinkFormat,
	ImageSourceUrlPriority,
	ExtraLinksImageSource,
	MetadataCardImageSource,
	EagleAddFolderMode,
	EagleFolderMapping,
	SearchScope,
	SUPPORTED_IMAGE_EXTENSIONS,
	SUPPORTED_VIDEO_EXTENSIONS,
	SUPPORTED_DOCUMENT_EXTENSIONS,
	ResolvedWebDAVProviderConfig,
} from './types';

type SettingsTabId = 'connections' | 'cloud' | 'adding' | 'embedding' | 'ai' | 'extras';

// Lets the user pick a model from the list a provider returned
class AiModelPickerModal extends FuzzySuggestModal<string> {
	constructor(app: App, private models: string[], private onChoose: (model: string) => void) {
		super(app);
		this.setPlaceholder('Choose a model…');
	}

	getItems(): string[] {
		return this.models;
	}

	getItemText(model: string): string {
		return model;
	}

	onChooseItem(model: string): void {
		this.onChoose(model);
	}
}

const SETTINGS_TABS: Array<{ id: SettingsTabId; label: string; description: string }> = [
	{ id: 'connections', label: 'Connections', description: 'How Eagle Bridge reaches Eagle and its Extra Links plugin.' },
	{ id: 'cloud', label: 'Cloud storage', description: 'Where image copies are uploaded so they display on your other devices.' },
	{ id: 'adding', label: 'Adding images', description: 'What happens when you paste or drop a new image into a note.' },
	{ id: 'embedding', label: 'Embedding', description: 'How images that are in Eagle appear in your notes.' },
	{ id: 'ai', label: 'AI', description: 'Optional AI help for naming, describing and tagging images as you add them to Eagle.' },
	{ id: 'extras', label: 'Extras', description: 'Excalidraw and Canvas support, and exporting or importing these settings.' },
];

export class CMDSPACEEagleSettingTab extends PluginSettingTab {
	plugin: CMDSPACELinkEagle;
	private activeTab: SettingsTabId = 'connections';
	// Whether the next export carries passwords and API keys. Asked each time, never saved.
	private exportIncludesSecrets = false;

	constructor(app: App, plugin: CMDSPACELinkEagle) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		// Many settings re-render the page to show or hide dependent options; keep the scroll position
		const scrollTop = containerEl.scrollTop;
		containerEl.empty();

		this.renderTabBar(containerEl);

		switch (this.activeTab) {
			case 'connections':
				this.renderEagleConnectionSection(containerEl);
				this.renderExtraLinksSettings(containerEl);
				break;
			case 'cloud':
				this.renderCloudSection(containerEl);
				break;
			case 'adding':
				this.renderPasteDestinationSection(containerEl);
				this.renderEagleFolderSection(containerEl);
				this.renderEagleTagsSection(containerEl);
				this.renderSourceCaptureSection(containerEl);
				this.renderBacklinksSection(containerEl);
				break;
			case 'embedding':
				this.renderImageLinksSection(containerEl);
				this.renderMetadataCardSection(containerEl);
				this.renderSearchSection(containerEl);
				break;
			case 'ai':
				this.renderAiSection(containerEl);
				break;
			case 'extras':
				this.renderExcalidrawSection(containerEl);
				this.renderCanvasSection(containerEl);
				this.renderSettingsTransferSection(containerEl);
				break;
		}

		this.renderFooter(containerEl);
		containerEl.scrollTop = scrollTop;
	}

	private renderTabBar(containerEl: HTMLElement): void {
		const tabBar = containerEl.createDiv({ cls: 'cmdspace-eagle-settings-tabs' });
		for (const tab of SETTINGS_TABS) {
			const tabBtn = tabBar.createEl('button', {
				text: tab.label,
				cls: `cmdspace-eagle-settings-tab-btn ${tab.id === this.activeTab ? 'is-active' : ''}`,
			});
			tabBtn.addEventListener('click', () => {
				if (tab.id === this.activeTab) return;
				this.activeTab = tab.id;
				this.display();
				containerEl.scrollTop = 0;
			});
		}

		const activeTab = SETTINGS_TABS.find(tab => tab.id === this.activeTab);
		if (activeTab) {
			containerEl.createEl('p', {
				text: activeTab.description,
				cls: 'setting-item-description cmdspace-eagle-settings-tab-desc',
			});
		}
	}

	private renderEagleConnectionSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Eagle app').setHeading();

		new Setting(containerEl)
			.setName('Eagle API base URL')
			.setDesc('Address of Eagle\'s local API (default: http://localhost:41595)')
			.addText(text => text
				.setPlaceholder('http://localhost:41595')
				.setValue(this.plugin.settings.eagleApiBaseUrl)
				.onChange(async (value) => {
					this.plugin.settings.eagleApiBaseUrl = value || 'http://localhost:41595';
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Connection timeout')
			.setDesc('How long to wait for Eagle to answer, in milliseconds')
			.addText(text => text
				.setPlaceholder('5000')
				.setValue(this.plugin.settings.connectionTimeout.toString())
				.onChange(async (value) => {
					const num = parseInt(value, 10);
					if (!isNaN(num) && num > 0) {
						this.plugin.settings.connectionTimeout = num;
						await this.plugin.saveSettings();
					}
				}));

		new Setting(containerEl)
			.setName('Test connection')
			.setDesc('Check that Eagle is running and reachable')
			.addButton(button => button
				.setButtonText('Test')
				.onClick(async () => {
					const api = new EagleApiService(this.plugin.settings, this.app.secretStorage);
					const info = await api.getApplicationInfo();
					if (info) {
						new Notice(`✓ Connected to Eagle ${info.version} (${info.platform})`);
					} else {
						new Notice('✗ Failed to connect to Eagle. Make sure Eagle is running.');
					}
				}));

	}

	private renderPasteDestinationSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Destination').setHeading();

		const vaultOffered = this.plugin.settings.enableVaultDestination;

		new Setting(containerEl)
			.setName('When pasting or dropping an image')
			.setDesc('Where a new image is saved. "Ask every time" shows the choices with a description of what each one does. Whether an image saved to Eagle is also uploaded to the cloud is set under Embedding.')
			.addDropdown(dropdown => {
				dropdown.addOption('ask', 'Ask every time');
				dropdown.addOption('eagle', 'Save to Eagle');
				if (vaultOffered) dropdown.addOption('local', 'Save to vault');
				dropdown.addOption('cloud', 'Upload to cloud only');
				dropdown
					.setValue(!vaultOffered && this.plugin.settings.imagePasteBehavior === 'local' ? 'ask' : this.plugin.settings.imagePasteBehavior)
					.onChange(async (value: ImagePasteBehavior) => {
						this.plugin.settings.imagePasteBehavior = value;
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName('Offer the vault as a destination')
			.setDesc('Show "Vault" among the choices when you paste or drop an image. Turn this off if you never keep images as vault attachments.')
			.addToggle(toggle => toggle
				.setValue(vaultOffered)
				.onChange(async (value) => {
					this.plugin.settings.enableVaultDestination = value;
					// A saved "Save to vault" has nothing to point at any more
					if (!value && this.plugin.settings.imagePasteBehavior === 'local') {
						this.plugin.settings.imagePasteBehavior = 'ask';
					}
					await this.plugin.saveSettings();
					this.display();
				}));

	}

	private renderSourceCaptureSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Image source').setHeading();

		new Setting(containerEl)
			.setName('Capture where an image came from')
			.setDesc('When you paste or drop an image from a web browser, record the page and image URLs it came from and pass them to Eagle.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enableImageSourceUrl)
				.onChange(async (value) => {
					this.plugin.settings.enableImageSourceUrl = value;
					await this.plugin.saveSettings();
					this.display();
				}));

		if (this.plugin.settings.enableImageSourceUrl) {
			new Setting(containerEl)
				.setName('URL saved as the Eagle website')
				.setDesc('Which captured URL goes into the item\'s website field in Eagle.')
				.addDropdown(dropdown => dropdown
					.addOption('page-first', 'Webpage URL (fallback to image URL)')
					.addOption('image-first', 'Direct image URL (fallback to webpage URL)')
					.addOption('page-only', 'Webpage URL only')
					.addOption('image-only', 'Direct image URL only')
					.setValue(this.plugin.settings.imageSourceUrlPriority)
					.onChange(async (value: ImageSourceUrlPriority) => {
						this.plugin.settings.imageSourceUrlPriority = value;
						await this.plugin.saveSettings();
					}));

			new Setting(containerEl)
				.setName('Save source links to Extra Links')
				.setDesc('Also list the captured URLs in the item\'s Extra Links panel in Eagle.'
					+ (this.plugin.settings.enableExtraLinks ? '' : ' Eagle Extra Links is turned off (Connections tab), so nothing is saved.'))
				.addDropdown(dropdown => dropdown
					.addOption('none', 'None')
					.addOption('page', 'Page URL')
					.addOption('image', 'Image URL')
					.addOption('both', 'Page URL and image URL')
					.setValue(this.plugin.settings.extraLinksImageSource)
					.onChange(async (value: ExtraLinksImageSource) => {
						this.plugin.settings.extraLinksImageSource = value;
						await this.plugin.saveSettings();
					}));

		}
	}

	private renderImageLinksSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Image links').setHeading();

		containerEl.createEl('p', {
			text: 'An embedded Eagle image links to its cloud copy when it has one. Otherwise it links to your Custom URL prefix.',
			cls: 'setting-item-description',
		});

		const activeProvider = this.plugin.settings.cloudProviders[this.plugin.settings.activeCloudProvider];
		const hasProvider = !!activeProvider && isCloudProviderConfigured(activeProvider, this.app.secretStorage);
		const hasPrefix = this.plugin.settings.eagleCustomUrlPrefix.trim().length > 0;

		new Setting(containerEl)
			.setName('Also upload to the cloud')
			.setDesc('When an image is saved to Eagle, or an item already in Eagle is embedded, also upload a copy to your cloud provider and link the note to it. An item is only ever uploaded once. The paste dialogs show this as a toggle, so you can decide differently for one image.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.eagleAlsoUploadToCloud)
				.onChange(async (value) => {
					this.plugin.settings.eagleAlsoUploadToCloud = value;
					await this.plugin.saveSettings();
					this.display();
				}));

		if (this.plugin.settings.eagleAlsoUploadToCloud && !hasProvider) {
			containerEl.createEl('p', {
				text: 'No cloud provider is set up yet, so nothing is uploaded. Set one up in the Cloud storage tab.',
				cls: 'setting-item-description cmdspace-eagle-setting-required',
			});
		}

		new Setting(containerEl)
			.setName('Custom URL prefix')
			.setDesc('Address of your own web or WebDAV server that serves the Eagle library folder (e.g. https://eagle.example.com). Used for an image that has no cloud copy. Leave it empty if you have no such server.')
			.addText(text => {
				text
					.setPlaceholder('https://eagle.example.com')
					.setValue(this.plugin.settings.eagleCustomUrlPrefix)
					.onChange(async (value) => {
						this.plugin.settings.eagleCustomUrlPrefix = value.trim();
						await this.plugin.saveSettings();
					});
				// Redraw on leaving the field, so the warning and the override below follow it
				text.inputEl.addEventListener('blur', () => this.display());
			});

		if (!hasPrefix) {
			containerEl.createEl('p', {
				text: 'No Custom URL prefix is set. An image with no cloud copy is linked by its file path, which only displays on this computer.',
				cls: 'setting-item-description cmdspace-eagle-setting-required',
			});
		} else {
			new Setting(containerEl)
				.setName('Custom URL address format')
				.setDesc('How an item\'s address under the prefix is written. Item ID (<prefix>/item/<ID>/<name>.png) keeps working when the item or the library is renamed, and needs a server that looks items up by ID, such as Eagle Serve with item addresses turned on. Library path (<prefix>/Main.library/images/<ID>.info/<name>.png) works with any web or WebDAV server that serves the library folder, but breaks on a rename.')
				.addDropdown(dropdown => dropdown
					.addOption('item-id', 'Item ID')
					.addOption('library-path', 'Library path')
					.setValue(this.plugin.settings.eagleCustomUrlFormat === 'library-path' ? 'library-path' : 'item-id')
					.onChange(async (value: EagleCustomUrlFormat) => {
						this.plugin.settings.eagleCustomUrlFormat = value;
						await this.plugin.saveSettings();
						this.display();
					}));

			if (this.plugin.settings.eagleCustomUrlFormat !== 'library-path') {
				new Setting(containerEl)
					.setName('Include the file name')
					.setDesc('End an item ID address with the item\'s file name: <prefix>/item/<ID>/<name>.png instead of <prefix>/item/<ID>. The server ignores the name, so the link works either way; it makes the link readable and gives it an extension, which some programs use to tell what a link is. A name in a link does not follow later renames in Eagle.')
					.addToggle(toggle => toggle
						.setValue(this.plugin.settings.eagleCustomUrlIncludeName)
						.onChange(async (value) => {
							this.plugin.settings.eagleCustomUrlIncludeName = value;
							await this.plugin.saveSettings();
						}));
			}

			new Setting(containerEl)
				.setName('Always use Custom URL prefix')
				.setDesc('Link to your own server even when an image has a cloud copy. With "Also upload to the cloud" on, the copy is still made and listed in the metadata card and in Eagle Extra Links, but the embed does not use it.')
				.addToggle(toggle => toggle
					.setValue(this.plugin.settings.eagleAlwaysUseCustomUrl)
					.onChange(async (value) => {
						this.plugin.settings.eagleAlwaysUseCustomUrl = value;
						await this.plugin.saveSettings();
					}));
		}

		new Setting(containerEl)
			.setName('Embedded image size')
			.setDesc('Whether an embed loads the full-size image or the small preview Eagle keeps beside it. Applies to links that use your Custom URL prefix or a file path; a cloud copy is always the full-size image. An item Eagle made no preview for is embedded full size. The "Paste Eagle item" dialog shows this as a toggle, so you can decide differently for one item.')
			.addDropdown(dropdown => dropdown
				.addOption('full', 'Full-size image')
				.addOption('thumbnail', 'Thumbnail')
				.setValue(this.plugin.settings.eagleEmbedThumbnail ? 'thumbnail' : 'full')
				.onChange(async (value) => {
					this.plugin.settings.eagleEmbedThumbnail = value === 'thumbnail';
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('When pasting an Eagle item')
			.setDesc('What to insert when you paste an Eagle item link, or an image copied inside Eagle.')
			.addDropdown(dropdown => dropdown
				.addOption('ask', 'Ask every time')
				.addOption('embed', 'Embed the image')
				.addOption('inline', 'Insert a link')
				.setValue(this.plugin.settings.eagleLinkPasteMode)
				.onChange(async (value: EagleLinkPasteMode) => {
					this.plugin.settings.eagleLinkPasteMode = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('"Open in Eagle" link format')
			.setDesc('Format of links that open an item in Eagle, used in metadata cards and inserted links.')
			.addDropdown(dropdown => dropdown
				.addOption('http', 'HTTP (http://localhost:41595/item?id=…)')
				.addOption('eagle', 'Eagle protocol (eagle://item/…)')
				.setValue(this.plugin.settings.eagleItemLinkFormat)
				.onChange(async (value: EagleItemLinkFormat) => {
					this.plugin.settings.eagleItemLinkFormat = value;
					await this.plugin.saveSettings();
				}));
	}

	private renderMetadataCardSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Metadata card').setHeading();

		new Setting(containerEl)
			.setName('Include metadata card')
			.setDesc('Add a short card below each embedded image with its type, size, dimensions, tags and links. Each part can be turned off below. Images uploaded straight to the cloud have no tags or Eagle link.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.insertThumbnail)
				.onChange(async (value) => {
					this.plugin.settings.insertThumbnail = value;
					await this.plugin.saveSettings();
					this.display();
				}));

		if (!this.plugin.settings.insertThumbnail) return;

		// What the card will look like with the parts chosen below, for an image that has everything
		const previewEl = containerEl.createDiv({ cls: 'setting-item-description cmdspace-eagle-card-preview' });
		const updatePreview = () => {
			const settings = this.plugin.settings;
			const sourceMode = settings.includeSourceInMetadataCard;
			const sourceLinks: string[] = [];
			if (sourceMode === 'page' || sourceMode === 'both') sourceLinks.push('Source: example.com');
			if (sourceMode === 'image' || sourceMode === 'both') sourceLinks.push('Direct: example.com');
			if (settings.includeLocalSourceInMetadataCard) sourceLinks.push('Source: File');
			const rows = getMetadataCardRows(settings, {
				ext: 'png',
				size: '3.4 MB',
				dimensions: '1920×1080',
				inCloud: true,
				tags: '#topic/ai #type/illustration',
				eagleLink: 'Open in Eagle',
				cloudLink: 'Cloud',
				sourceLinks,
			});
			previewEl.empty();
			previewEl.createDiv({ cls: 'cmdspace-eagle-card-preview-label', text: 'Preview' });
			if (rows.length === 0) {
				previewEl.createDiv({ text: 'Every part is turned off, so no card is added.' });
				return;
			}
			for (const row of rows) {
				previewEl.createDiv({ cls: 'cmdspace-eagle-card-preview-row', text: row.replace(/\*\*/g, '') });
			}
		};

		// One on/off setting for a part of the card
		const addPartToggle = (
			name: string,
			desc: string,
			read: () => boolean,
			write: (value: boolean) => void
		): void => {
			new Setting(containerEl)
				.setName(name)
				.setDesc(desc)
				.addToggle(toggle => toggle
					.setValue(read())
					.onChange(async (value) => {
						write(value);
						await this.plugin.saveSettings();
						updatePreview();
					}));
		};
		const settings = this.plugin.settings;

		addPartToggle('File type in the card', 'The image\'s format, such as PNG.',
			() => settings.includeTypeInMetadataCard, (value) => { settings.includeTypeInMetadataCard = value; });
		addPartToggle('File size in the card', 'How large the file is, such as 3.4 MB.',
			() => settings.includeSizeInMetadataCard, (value) => { settings.includeSizeInMetadataCard = value; });
		addPartToggle('Dimensions in the card', 'The image\'s width and height in pixels.',
			() => settings.includeDimensionsInMetadataCard, (value) => { settings.includeDimensionsInMetadataCard = value; });
		addPartToggle('Cloud or local icon in the card', 'A cloud when the image has a cloud copy, a folder when it does not.',
			() => settings.includeStorageInMetadataCard, (value) => { settings.includeStorageInMetadataCard = value; });
		addPartToggle('Tags in the card', 'List the item\'s Eagle tags in the card, written as valid Obsidian tags: a colon or slash becomes a nested tag ("Topic: AI" is written #topic/ai), and spaces and other punctuation become hyphens. Turn this off to keep Eagle tags out of your notes.',
			() => settings.includeTagsInMetadataCard, (value) => { settings.includeTagsInMetadataCard = value; });
		addPartToggle('"Open in Eagle" link in the card', 'A link that opens the item in Eagle on this computer.',
			() => settings.includeEagleLinkInMetadataCard, (value) => { settings.includeEagleLinkInMetadataCard = value; });
		addPartToggle('Cloud link in the card', 'A link to the image\'s cloud copy, when it has one.',
			() => settings.includeCloudLinkInMetadataCard, (value) => { settings.includeCloudLinkInMetadataCard = value; });

		new Setting(containerEl)
			.setName('Source links in the card')
			.setDesc('Link back to where the image came from: the web page, the image file on that page, or both.')
			.addDropdown(dropdown => dropdown
				.addOption('none', 'None')
				.addOption('page', 'Page URL')
				.addOption('image', 'Image URL')
				.addOption('both', 'Page URL and image URL')
				.setValue(this.plugin.settings.includeSourceInMetadataCard)
				.onChange(async (value: MetadataCardImageSource) => {
					this.plugin.settings.includeSourceInMetadataCard = value;
					await this.plugin.saveSettings();
					updatePreview();
				}));

		addPartToggle('Local file link in the card', 'For images dragged or pasted from File Explorer or Finder, link to the original file on this computer.',
			() => settings.includeLocalSourceInMetadataCard, (value) => { settings.includeLocalSourceInMetadataCard = value; });

		updatePreview();
	}

	private renderEagleFolderSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Eagle folder').setHeading();

		new Setting(containerEl)
			.setName('When adding an item to Eagle')
			.setDesc('Which folder in your Eagle library new images go into.')
			.addDropdown(dropdown => dropdown
				.addOption('ask', 'Ask')
				.addOption('target', 'Add to Target Folder')
				.addOption('mirror', 'Mirror Obsidian Folder Hierarchy')
				.addOption('map', 'Use Folder Map')
				.setValue(this.plugin.settings.addFolderMode || (this.plugin.settings.enableDefaultFolder ? 'target' : 'target'))
				.onChange(async (value: EagleAddFolderMode) => {
					this.plugin.settings.addFolderMode = value;
					await this.plugin.saveSettings();
					this.display();
				}));

		if (this.plugin.settings.addFolderMode === 'target') {
			new Setting(containerEl)
				.setName('Target folder')
				.setDesc(this.plugin.settings.defaultFolderName || 'No folder selected (Root library)')
				.addButton(button => button
					.setButtonText('Select Folder')
					.onClick(async () => {
						const api = new EagleApiService(this.plugin.settings, this.app.secretStorage);
						const folders = await api.listFolders();
						
						if (!folders || folders.length === 0) {
							new Notice('No folders found or Eagle is not connected.');
							return;
						}

						const { flattenEagleFolders, EagleFolderModal } = await import('./modals');
						const flattened = flattenEagleFolders(folders);

						const modal = new EagleFolderModal(this.app, flattened, async (folderId) => {
							const selected = flattened.find(f => f.id === folderId);
							if (selected) {
								this.plugin.settings.defaultFolder = selected.id;
								this.plugin.settings.defaultFolderName = selected.path;
								await this.plugin.saveSettings();
								this.display();
							}
						});
						modal.open();
					}))
				.addButton(button => button
					.setButtonText('Clear')
					.onClick(async () => {
						this.plugin.settings.defaultFolder = '';
						this.plugin.settings.defaultFolderName = '';
						await this.plugin.saveSettings();
						this.display();
					}));
		} else if (this.plugin.settings.addFolderMode === 'ask') {
			const recentCount = (this.plugin.settings.recentEagleFolders || []).length;
			const desc = recentCount > 0
				? `Prompts you with a searchable folder picker before each upload, featuring ${recentCount} recently used folder(s).`
				: 'Prompts you with a searchable folder picker before each upload, featuring your recently used folders.';

			const askSetting = new Setting(containerEl)
				.setName('Folder prompt')
				.setDesc(desc);

			if (recentCount > 0) {
				askSetting.addButton(button => button
					.setButtonText('Clear Recent History')
					.onClick(async () => {
						this.plugin.settings.recentEagleFolders = [];
						await this.plugin.saveSettings();
						new Notice('Recent Eagle folders cleared.');
						this.display();
					}));
			}
			this.renderMirrorRootFolderSettings(containerEl, true);
		} else if (this.plugin.settings.addFolderMode === 'mirror') {
			new Setting(containerEl)
				.setName('Folder hierarchy mirroring')
				.setDesc('Automatically creates and mirrors the active note’s folder hierarchy inside Eagle relative to the vault and library roots. If the note is at the vault root, attachments are placed in the root library.');
			this.renderMirrorRootFolderSettings(containerEl, false);
		} else if (this.plugin.settings.addFolderMode === 'map') {
			new Setting(containerEl)
				.setName('Folder mappings')
				.setDesc('Map Obsidian vault folders to corresponding Eagle folders. Subfolders automatically inherit their parent folder mapping unless specifically mapped.')
				.addButton(button => button
					.setButtonText('Add Folder Mapping')
					.setCta()
					.onClick(async () => {
						const api = new EagleApiService(this.plugin.settings, this.app.secretStorage);
						const connected = await api.isConnected();
						if (!connected) {
							new Notice('Eagle is not running. Please start Eagle and try again.');
							return;
						}
						const { AddFolderMappingModal } = await import('./modals');
						const modal = new AddFolderMappingModal(this.app, api, async (newMapping) => {
							this.plugin.settings.folderMappings = this.plugin.settings.folderMappings || [];
							const existingIndex = this.plugin.settings.folderMappings.findIndex(
								m => m.obsidianFolder.toLowerCase() === newMapping.obsidianFolder.toLowerCase()
							);
							if (existingIndex >= 0) {
								this.plugin.settings.folderMappings[existingIndex] = newMapping;
							} else {
								this.plugin.settings.folderMappings.push(newMapping);
							}
							await this.plugin.saveSettings();
							this.display();
						});
						modal.open();
					}));

			const mappings = this.plugin.settings.folderMappings || [];
			if (mappings.length > 0) {
				const listEl = containerEl.createDiv({ cls: 'cmdspace-eagle-mapping-list' });
				for (const mapping of mappings) {
					const rowEl = listEl.createDiv({ cls: 'cmdspace-eagle-mapping-row' });
					const pathsEl = rowEl.createDiv({ cls: 'cmdspace-eagle-mapping-paths' });
					pathsEl.createSpan({ cls: 'cmdspace-eagle-mapping-vault', text: mapping.obsidianFolder || '/' });
					pathsEl.createSpan({ cls: 'cmdspace-eagle-mapping-arrow', text: ' ➔ ' });
					pathsEl.createSpan({ cls: 'cmdspace-eagle-mapping-eagle', text: mapping.eagleFolderName || mapping.eagleFolderId });

					const btn = rowEl.createEl('button', { text: 'Delete', cls: 'mod-warning' });
					btn.onclick = async () => {
						this.plugin.settings.folderMappings = (this.plugin.settings.folderMappings || []).filter(m => m.id !== mapping.id);
						await this.plugin.saveSettings();
						this.display();
					};
				}
			} else {
				const emptyEl = containerEl.createDiv({ cls: 'cmdspace-eagle-mapping-empty' });
				emptyEl.createEl('p', { text: 'No folder mappings configured yet. Click "Add Folder Mapping" to create one.', cls: 'cmds-eagle-muted' });
			}
		}

	}

	private renderEagleTagsSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Eagle tags').setHeading();

		new Setting(containerEl)
			.setName('Add default tags')
			.setDesc('Tag every image you paste or drop into Eagle with the tags below.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enableDefaultTags)
				.onChange(async (value) => {
					this.plugin.settings.enableDefaultTags = value;
					await this.plugin.saveSettings();
					this.display(); // re-render to show/hide the tags input
				}));

		if (this.plugin.settings.enableDefaultTags) {
			new Setting(containerEl)
				.setName('Default tags')
				.setDesc('Comma-separated list of tags to add (e.g. obsidian, reference)')
				.addText(text => text
					.setPlaceholder('obsidian, reference')
					.setValue(this.plugin.settings.defaultTags)
					.onChange(async (value) => {
						this.plugin.settings.defaultTags = value;
						await this.plugin.saveSettings();
					}));
		}

	}

	private renderBacklinksSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Backlinks to your notes').setHeading();

		new Setting(containerEl)
			.setName('Add a backlink to the note')
			.setDesc('When an image is added to Eagle or an Eagle item is pasted, save a link on the item that opens the note it was used in. Uses the Advanced URI plugin.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enableBacklinks)
				.onChange(async (value) => {
					this.plugin.settings.enableBacklinks = value;
					await this.plugin.saveSettings();
					this.display();
				}));

		if (this.plugin.settings.enableBacklinks) {
			new Setting(containerEl)
				.setName('Note ID property')
				.setDesc('Frontmatter property that identifies the note, so the link survives renames. Must match the "UID field" setting in Advanced URI. Created on the note if missing. Defaults to "id".')
				.addText(text => text
					.setPlaceholder('id')
					.setValue(this.plugin.settings.frontmatterIdField)
					.onChange(async (value) => {
						this.plugin.settings.frontmatterIdField = value.trim() || 'id';
						await this.plugin.saveSettings();
					}));

			new Setting(containerEl)
				.setName('Save backlinks to')
				.setDesc('Extra Links keeps backlinks in their own panel in Eagle. Eagle\'s own fields puts them in the item\'s website or notes field instead.')
				.addDropdown(dropdown => dropdown
					.addOption('extra-links', 'Eagle Extra Links')
					.addOption('legacy', 'Eagle\'s own fields')
					.setValue(this.plugin.settings.backlinkMode)
					.onChange(async (value: BacklinkMode) => {
						this.plugin.settings.backlinkMode = value;
						await this.plugin.saveSettings();
						this.display();
					}));

			if (this.plugin.settings.backlinkMode === 'extra-links') {
				if (!this.plugin.settings.enableExtraLinks) {
					const pausedEl = containerEl.createEl('p', {
						text: 'Eagle Extra Links is turned off, so no backlinks are being saved. Turn it on in the Connections tab, or save backlinks to Eagle\'s own fields.',
						cls: 'setting-item-description cmdspace-eagle-setting-required',
					});
					pausedEl.style.marginTop = '0';
				}
			} else {
				new Setting(containerEl)
					.setName('Eagle field')
					.setDesc('Which of the item\'s fields in Eagle receives the backlink.')
					.addDropdown(dropdown => dropdown
						.addOption('url', 'Website (URL)')
						.addOption('note', 'Notes')
						.addOption('both', 'Both')
						.setValue(this.plugin.settings.backlinkDestination)
						.onChange(async (value: 'url' | 'note' | 'both') => {
							this.plugin.settings.backlinkDestination = value;
							await this.plugin.saveSettings();
						}));
			}
		}

	}

	private renderExcalidrawSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Excalidraw').setHeading();

		new Setting(containerEl)
			.setName('Embed images in Excalidraw by URL')
			.setDesc('When you paste or drop an image or an Eagle item onto an Excalidraw drawing, embed it from a URL that works on your other devices instead of saving a vault attachment. Uses the same link as an embed in a note: a cloud copy, or your Custom URL prefix. With no Custom URL prefix, a cloud copy is always made. Without a way to make such a URL, Excalidraw handles the paste as usual. Requires the Excalidraw plugin.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.excalidrawIntegration)
				.onChange(async (value) => {
					this.plugin.settings.excalidrawIntegration = value;
					await this.plugin.saveSettings();
					// Attach to any open drawings now; disabling takes effect immediately
					// because the paste/drop handlers no-op when the setting is off.
					if (value) this.plugin.scanAndAttachExcalidrawContainers();
				}));

		new Setting(containerEl)
			.setName('Also add new images to Eagle')
			.setDesc('Add pasted or dropped images that are not in Eagle yet to your library, using the same folder, tags, source capture and backlink settings as images pasted into a note.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.excalidrawImportToEagle)
				.onChange(async (value) => {
					this.plugin.settings.excalidrawImportToEagle = value;
					await this.plugin.saveSettings();
				}));
	}

	private renderAiSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Provider').setHeading();

		new Setting(containerEl)
			.setName('AI provider')
			.setDesc('Powers the wand buttons next to Name, Description and Tags in the dialog shown when you add an image to Eagle. With Anthropic, OpenAI or Gemini, each click sends that image, and for tags your tag list, to the provider. LM Studio runs on your own computer.')
			.addDropdown(dropdown => dropdown
				.addOption('none', AI_PROVIDER_LABELS.none)
				.addOption('anthropic', AI_PROVIDER_LABELS.anthropic)
				.addOption('openai', AI_PROVIDER_LABELS.openai)
				.addOption('gemini', AI_PROVIDER_LABELS.gemini)
				.addOption('openai-compatible', AI_PROVIDER_LABELS['openai-compatible'])
				.addOption('lmstudio', AI_PROVIDER_LABELS.lmstudio)
				.setValue(this.plugin.settings.aiProvider)
				.onChange(async (value: AiProviderType) => {
					this.plugin.settings.aiProvider = value;
					await this.plugin.saveSettings();
					this.display();
				}));

		const provider = this.plugin.settings.aiProvider;
		if (provider === 'none') {
			this.renderLmStudioOffer(containerEl);
			return;
		}

		const config = this.plugin.settings.aiProviders[provider];
		const label = AI_PROVIDER_LABELS[provider];
		new Setting(containerEl).setName(label).setHeading();

		if (provider === 'openai-compatible') {
			new Setting(containerEl)
				.setName('Server address')
				.setDesc('Base address of the server\'s OpenAI-style API, including any version segment, for example https://example.com/v1. Requests are sent to /chat/completions under it.')
				.addText(text => text
					.setPlaceholder('https://example.com/v1')
					.setValue(config.baseUrl || '')
					.onChange(async (value) => {
						config.baseUrl = value.trim();
						await this.plugin.saveSettings();
					}));
		}

		if (provider === 'lmstudio') {
			new Setting(containerEl)
				.setName('Server address')
				.setDesc(`Where LM Studio's local server listens (default: ${LM_STUDIO_DEFAULT_URL})`)
				.addText(text => text
					.setPlaceholder(LM_STUDIO_DEFAULT_URL)
					.setValue(config.baseUrl || '')
					.onChange(async (value) => {
						config.baseUrl = value.trim() || LM_STUDIO_DEFAULT_URL;
						await this.plugin.saveSettings();
					}));

			// Checked every time the tab opens, so a stopped server is visible without a click
			const statusSetting = new Setting(containerEl)
				.setName('Detection')
				.setDesc('Looking for LM Studio…');
			void (async () => {
				const apiKey = this.readSecretQuietly(config.apiKeySecret);
				const status = await detectLmStudio(config.baseUrl || LM_STUDIO_DEFAULT_URL, apiKey);
				let message: string;
				if (status.state === 'ready') {
					message = `✓ LM Studio detected with ${status.models.length} model${status.models.length === 1 ? '' : 's'} available.`;
				} else if (status.state === 'needs-key') {
					if (apiKey) {
						message = '⚠ LM Studio was detected, but it rejected the API key below.';
					} else if (config.apiKeySecret) {
						message = '⚠ LM Studio was detected, but the secret chosen below has no value on this computer.';
					} else {
						message = '⚠ LM Studio was detected, but it requires an API key. Choose it below.';
					}
				} else {
					message = `⚠ LM Studio was not found at ${config.baseUrl || LM_STUDIO_DEFAULT_URL}. Start its local server, or check the address.`;
				}
				statusSetting.setDesc(message);
				statusSetting.descEl.toggleClass('cmdspace-eagle-setting-required', status.state !== 'ready');
			})();
		}

		const keyOptional = provider === 'openai-compatible' || provider === 'lmstudio';
		new Setting(containerEl)
			.setName(keyOptional ? 'API key (optional)' : 'API key')
			.setDesc(keyOptional
				? 'Only needed if the server requires one.'
				: `Your ${label} API key. Choose a secret or create one. It is kept in Obsidian's secret storage, not in the plugin's settings file.`)
			.addComponent(el => new SecretComponent(this.app, el)
				.setValue(config.apiKeySecret)
				.onChange(async (id) => {
					config.apiKeySecret = id;
					await this.plugin.saveSettings();
				}));

		let modelDesc = 'A model that accepts images. Type its name, or use Browse to pick from the provider\'s list.';
		if (provider === 'anthropic') {
			modelDesc = 'Defaults to Claude Haiku 5.5 (claude-haiku-5-5). Type another model name, or use Browse to pick from the models your key can use.';
		} else if (provider === 'lmstudio') {
			modelDesc = 'Leave empty to use a loaded vision model automatically, or use Browse to pick one.';
		}

		new Setting(containerEl)
			.setName('Model')
			.setDesc(modelDesc)
			.addText(text => text
				.setPlaceholder(provider === 'lmstudio' ? 'Automatic' : 'Model name')
				.setValue(config.model)
				.onChange(async (value) => {
					config.model = value.trim();
					await this.plugin.saveSettings();
				}))
			.addButton(button => button
				.setButtonText('Browse')
				.onClick(async () => {
					button.setDisabled(true);
					try {
						const models = await listAiModels(provider, config, this.app.secretStorage);
						if (models.length === 0) {
							new Notice(`${label} did not list any models.`);
							return;
						}
						new AiModelPickerModal(this.app, models, (model) => {
							config.model = model;
							void this.plugin.saveSettings().then(() => this.display());
						}).open();
					} catch (error) {
						new Notice(`✗ ${error instanceof Error ? error.message : 'Could not load the model list.'}`, 8000);
					} finally {
						button.setDisabled(false);
					}
				}));

		// "None" is only offered where it is known to work: it was tested against LM Studio,
		// and the cloud providers do not all accept it
		const isLocalServer = provider === 'lmstudio' || provider === 'openai-compatible';
		let effortDesc = 'How much the model thinks before answering. Provider default leaves it to the model. Lower is faster and cheaper; higher may give better suggestions. A level the model rejects is left out automatically.';
		if (isLocalServer) {
			effortDesc = 'How much the model thinks before answering. Provider default leaves it to the model: a reasoning model then thinks at length, which can take 20 seconds or more for a short title. Low shortens the thinking, High lengthens it, and None skips it for an answer in about a second. Models that do not reason ignore this, and a level the model rejects is left out automatically.';
		} else if (provider === 'anthropic') {
			effortDesc = 'How much effort Claude puts into the answer: how deeply it thinks and how thorough it is. Provider default leaves it to the model. Lower is faster and cheaper; higher may give better suggestions. A level the model rejects is left out automatically.';
		}
		new Setting(containerEl)
			.setName('Effort')
			.setDesc(effortDesc)
			.addDropdown(dropdown => {
				dropdown.addOption('default', 'Provider default');
				if (isLocalServer) dropdown.addOption('none', 'None (skip thinking)');
				dropdown
					.addOption('low', 'Low')
					.addOption('medium', 'Medium')
					.addOption('high', 'High')
					.setValue(config.effort || 'default')
					.onChange(async (value: AiEffort) => {
						config.effort = value;
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName('Test connection')
			.setDesc('Check that the provider can be reached with these settings. No image is sent.')
			.addButton(button => button
				.setButtonText('Test')
				.onClick(async () => {
					button.setDisabled(true);
					try {
						const models = await listAiModels(provider, config, this.app.secretStorage);
						let message = `✓ Connected to ${label}. ${models.length} model${models.length === 1 ? '' : 's'} available.`;
						if (config.model && models.length > 0 && !models.includes(config.model)) {
							message += ` The chosen model "${config.model}" is not in that list.`;
						}
						new Notice(message, 8000);
					} catch (error) {
						new Notice(`✗ ${error instanceof Error ? error.message : `Could not connect to ${label}.`}`, 8000);
					} finally {
						button.setDisabled(false);
					}
				}));

		this.renderAiTagSettings(containerEl);
		this.renderAiHintTemplateSettings(containerEl);
	}

	private renderAiHintTemplateSettings(containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName('Hint templates')
			.setDesc('Ready-made hints offered in the Templates list beside the AI hints box. Choosing one adds its text to the box, where you can still edit it. Each has a name for the list and the hint itself.')
			.setHeading();

		const templates = this.plugin.settings.aiHintTemplates;
		templates.forEach((template, index) => {
			const row = new Setting(containerEl)
				.addText(text => {
					text.inputEl.addClass('cmdspace-eagle-template-name');
					text
						.setPlaceholder('Name')
						.setValue(template.name)
						.onChange(async (value) => {
							template.name = value;
							await this.plugin.saveSettings();
						});
				})
				.addText(text => {
					text.inputEl.addClass('cmdspace-eagle-template-text');
					text
						.setPlaceholder('What the hint should say')
						.setValue(template.text)
						.onChange(async (value) => {
							template.text = value;
							await this.plugin.saveSettings();
						});
				})
				.addExtraButton(button => button
					.setIcon('trash')
					.setTooltip('Delete this template')
					.onClick(async () => {
						templates.splice(index, 1);
						await this.plugin.saveSettings();
						this.display();
					}));
			row.settingEl.addClass('cmdspace-eagle-template-row');
		});

		let restoreArmed = false;
		new Setting(containerEl)
			.addButton(button => button
				.setButtonText('Add template')
				.setCta()
				.onClick(async () => {
					templates.push({ name: '', text: '' });
					await this.plugin.saveSettings();
					this.display();
				}))
			.addButton(button => button
				.setButtonText('Restore defaults')
				.setTooltip('Replace this list with the built-in templates')
				.onClick(async () => {
					// Replacing the list discards the user's own templates, so ask for a second click
					if (!restoreArmed) {
						restoreArmed = true;
						button.setButtonText('Click again to replace all templates');
						button.setWarning();
						return;
					}
					this.plugin.settings.aiHintTemplates = DEFAULT_AI_HINT_TEMPLATES.map(template => ({ ...template }));
					await this.plugin.saveSettings();
					this.display();
				}));
	}

	private renderAiTagSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Tag suggestions').setHeading();

		// A whole-number field that saves what is typed, and on leaving the field shows the
		// value actually in effect (out-of-range entries are brought within bounds)
		const addCountField = (
			setting: Setting,
			min: number,
			read: () => number,
			write: (value: number) => void
		): void => {
			setting.addText(text => {
				text.inputEl.type = 'number';
				text.inputEl.min = String(min);
				text.inputEl.max = String(AI_MAX_TAGS_LIMIT);
				text.inputEl.step = '1';
				text.inputEl.addClass('cmdspace-eagle-count-input');
				text
					.setValue(String(read()))
					.onChange(async (value) => {
						const parsed = parseInt(value, 10);
						if (isNaN(parsed)) return;
						write(Math.min(AI_MAX_TAGS_LIMIT, Math.max(min, parsed)));
						await this.plugin.saveSettings();
					});
				text.inputEl.addEventListener('blur', () => text.setValue(String(read())));
			});
		};

		addCountField(
			new Setting(containerEl)
				.setName('Tags added per click')
				.setDesc(`The most tags the tag wand adds each time you click it, from 1 to ${AI_MAX_TAGS_LIMIT}. Tags already on the image do not count.`),
			1,
			() => resolveAiTagLimits(this.plugin.settings).maxTags,
			(value) => { this.plugin.settings.aiMaxTags = value; }
		);

		addCountField(
			new Setting(containerEl)
				.setName('New tags allowed')
				.setDesc('How many of those may be tags that are not in your Eagle library yet. Set it to 0 to only ever use existing tags. It cannot exceed the number above.'),
			0,
			() => resolveAiTagLimits(this.plugin.settings).maxNewTags,
			(value) => { this.plugin.settings.aiMaxNewTags = value; }
		);

		new Setting(containerEl)
			.setName('New tag format')
			.setDesc('How a tag that is not in your library yet is written. The first three choices matter only if your library files tags under prefixes, such as "Topic: AI" or "topic/ai"; the prefixes and the punctuation between prefix and value are read from your own tags. Follow the library\'s mix: one of your prefixes when one fits, plain otherwise. Always use a prefix: every new tag gets one, a new prefix being made if none of yours fits. Never use a prefix: every new tag is plain; your existing prefixed tags are still suggested. Use my own examples: new tags copy the form of examples you type, whatever your library does.')
			.addDropdown(dropdown => dropdown
				.addOption('mix', 'Follow the library\'s mix')
				.addOption('always', 'Always use a prefix')
				.addOption('never', 'Never use a prefix')
				.addOption('custom', 'Use my own examples')
				.setValue(resolveNewTagFormat(this.plugin.settings.aiNewTagFormat))
				.onChange(async (value: AiNewTagFormat) => {
					this.plugin.settings.aiNewTagFormat = value;
					await this.plugin.saveSettings();
					this.display();
				}));

		if (resolveNewTagFormat(this.plugin.settings.aiNewTagFormat) === 'custom') {
			new Setting(containerEl)
				.setName('Example new tags')
				.setDesc('One or more tags written the way you want new tags to look, separated by commas. The model copies their form, not the tags themselves. While this is empty, the library\'s mix is followed.')
				.addText(text => {
					text.inputEl.addClass('cmdspace-eagle-tag-examples-input');
					text
						.setPlaceholder('Topic: World of Warcraft, Type: Illustration')
						.setValue(this.plugin.settings.aiNewTagExamples || '')
						.onChange(async (value) => {
							this.plugin.settings.aiNewTagExamples = value;
							await this.plugin.saveSettings();
						});
				});
		}
	}

	/**
	 * A picker for choosing or creating a secret, showing the one with id `current`. Only the
	 * id is saved, through `onPick`; the secret's value stays in Obsidian's secret storage.
	 */
	private secretPicker(el: HTMLElement, current: string | undefined, onPick: (id: string) => Promise<void>): SecretComponent {
		return new SecretComponent(this.app, el)
			.setValue(current ?? '')
			.onChange(async (id) => { await onPick(id); });
	}

	/**
	 * The value of a chosen secret, or an empty string when none is chosen or it has no value
	 * on this computer. For previews and detection, where a missing secret is shown as a
	 * status rather than treated as an error.
	 */
	private readSecretQuietly(id: string): string {
		try {
			return resolveSecret(this.app.secretStorage, id);
		} catch {
			return '';
		}
	}

	// With no provider chosen, offer LM Studio if one is running on this computer
	private renderLmStudioOffer(containerEl: HTMLElement): void {
		const offerEl = containerEl.createDiv();
		const config = this.plugin.settings.aiProviders.lmstudio;

		void (async () => {
			const status = await detectLmStudio(config.baseUrl || LM_STUDIO_DEFAULT_URL, this.readSecretQuietly(config.apiKeySecret));
			if (status.state === 'not-found') return;

			new Setting(offerEl)
				.setName('LM Studio detected')
				.setDesc(status.state === 'ready'
					? `LM Studio is running on this computer with ${status.models.length} model${status.models.length === 1 ? '' : 's'} available.`
					: 'LM Studio is running on this computer. It requires an API key, which you can enter after selecting it.')
				.addButton(button => button
					.setButtonText('Use LM Studio')
					.setCta()
					.onClick(async () => {
						this.plugin.settings.aiProvider = 'lmstudio';
						await this.plugin.saveSettings();
						this.display();
					}));
		})();
	}

	// ── Export and import ──

	private renderSettingsTransferSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Export and import settings').setHeading();

		new Setting(containerEl)
			.setName('Include passwords and API keys')
			.setDesc('Your credentials are kept in the secret storage of Obsidian, and a settings file lists only which secrets are used. Off: the file leaves out the values of those secrets, and importing it keeps the secrets already saved here. On: the file also contains the values as readable text, so keep it somewhere private.')
			.addToggle(toggle => toggle
				.setValue(this.exportIncludesSecrets)
				.onChange((value) => {
					this.exportIncludesSecrets = value;
				}));

		new Setting(containerEl)
			.setName('Export settings')
			.setDesc('Save every Eagle Bridge setting to a file, as a backup or to load in another vault or on another computer.')
			.addButton(button => button
				.setButtonText('Save to file')
				.setCta()
				.onClick(() => { void this.exportSettingsToFile(); }))
			.addButton(button => button
				.setButtonText('Copy')
				.setTooltip('Copy the settings to the clipboard instead')
				.onClick(async () => {
					await navigator.clipboard.writeText(this.buildExportText());
					new Notice(this.exportIncludesSecrets
						? 'Settings copied, including passwords and API keys'
						: 'Settings copied, without passwords and API keys');
				}));

		new Setting(containerEl)
			.setName('Import settings')
			.setDesc('Load settings from an exported file. You are shown what would change, and nothing changes until you confirm.')
			.addButton(button => button
				.setButtonText('Choose file')
				.onClick(() => { void this.importSettingsFromFile(); }))
			.addButton(button => button
				.setButtonText('Paste')
				.setTooltip('Read settings copied to the clipboard instead')
				.onClick(async () => {
					this.reviewSettingsImport(await navigator.clipboard.readText());
				}));
	}

	private buildExportText(): string {
		const file = buildSettingsExport(this.plugin.settings, this.plugin.manifest.version, this.exportIncludesSecrets, this.app.secretStorage);
		return JSON.stringify(file, null, '\t') + '\n';
	}

	// Obsidian's own save and open dialogs, as it uses for exporting a PDF. Null if unavailable.
	private getFileDialog(): { showSaveDialog: (options: unknown) => Promise<{ canceled: boolean; filePath?: string }>; showOpenDialog: (options: unknown) => Promise<{ canceled: boolean; filePaths: string[] }> } | null {
		try {
			const electron = (window as any).electron || (window as any).require?.('electron');
			return electron?.remote?.dialog || null;
		} catch {
			return null;
		}
	}

	private async exportSettingsToFile(): Promise<void> {
		const text = this.buildExportText();
		const fileName = settingsExportFileName();
		const filters = [{ name: 'Settings files', extensions: ['json'] }];

		try {
			const dialog = this.getFileDialog();
			if (dialog) {
				const result = await dialog.showSaveDialog({ defaultPath: fileName, filters, properties: ['showOverwriteConfirmation'] });
				if (result.canceled || !result.filePath) return;
				await promises.writeFile(result.filePath, text, 'utf8');
				new Notice(`Settings saved to ${result.filePath}`);
				return;
			}

			// No dialog to ask with: hand the file to the browser's own download
			const link = document.createElement('a');
			link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
			link.download = fileName;
			link.click();
			URL.revokeObjectURL(link.href);
		} catch (error) {
			console.error('[Eagle Bridge] Could not export settings:', error);
			new Notice(`Could not save the settings file: ${error instanceof Error ? error.message : 'unknown error'}`);
		}
	}

	private async importSettingsFromFile(): Promise<void> {
		const filters = [{ name: 'Settings files', extensions: ['json'] }];

		try {
			const dialog = this.getFileDialog();
			if (dialog) {
				const result = await dialog.showOpenDialog({ filters, properties: ['openFile'] });
				if (result.canceled || result.filePaths.length === 0) return;
				this.reviewSettingsImport(await promises.readFile(result.filePaths[0], 'utf8'));
				return;
			}

			// No dialog to ask with: use a file input
			const input = document.createElement('input');
			input.type = 'file';
			input.accept = '.json,application/json';
			input.addEventListener('change', () => {
				const file = input.files?.[0];
				if (file) void file.text().then(text => this.reviewSettingsImport(text));
			});
			input.click();
		} catch (error) {
			console.error('[Eagle Bridge] Could not read the settings file:', error);
			new Notice(`Could not read the settings file: ${error instanceof Error ? error.message : 'unknown error'}`);
		}
	}

	// Works out what importing `text` would change and asks before doing it.
	private reviewSettingsImport(text: string): void {
		let plan: SettingsImportPlan;
		try {
			plan = planSettingsImport(text, this.plugin.settings, this.app.secretStorage);
		} catch (error) {
			new Notice(error instanceof Error ? error.message : 'This is not an Eagle Bridge settings file.');
			return;
		}

		new SettingsImportModal(this.app, plan, this.plugin.manifest.version, async () => {
			await this.plugin.applyImportedSettings(plan.settings, plan.secretValues);
			this.display();
			new Notice(`Imported settings: ${plan.changed.length} changed`);
		}).open();
	}

	private renderCanvasSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Canvas').setHeading();

		new Setting(containerEl)
			.setName('Embed images in Canvas by URL')
			.setDesc('When you paste or drop an image or an Eagle item onto an Obsidian Canvas, add it as a card that loads the image from a URL that works on your other devices, instead of saving a vault attachment. Without a way to make such a URL, Canvas handles the paste as usual.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.canvasIntegration)
				.onChange(async (value) => {
					this.plugin.settings.canvasIntegration = value;
					await this.plugin.saveSettings();
					if (value) this.plugin.scanAndAttachCanvasViews();
					this.display();
				}));

		if (!this.plugin.settings.canvasIntegration) return;

		new Setting(containerEl)
			.setName('Also add new images to Eagle')
			.setDesc('Add pasted or dropped images that are not in Eagle yet to your library, using the same folder, tags, source capture and backlink settings as images pasted into a note.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.canvasImportToEagle)
				.onChange(async (value) => {
					this.plugin.settings.canvasImportToEagle = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Card type')
			.setDesc('Text card: a card containing the image, plus its metadata card when that is enabled. Link card: a web card that loads the image address directly.')
			.addDropdown(dropdown => dropdown
				.addOption('text', 'Text card')
				.addOption('link', 'Link card')
				.addOption('ask', 'Ask every time')
				.setValue(this.plugin.settings.canvasNodeType)
				.onChange(async (value: CanvasNodeType) => {
					this.plugin.settings.canvasNodeType = value;
					await this.plugin.saveSettings();
				}));
	}

	private renderSearchSection(containerEl: HTMLElement): void {
		new Setting(containerEl)
			.setName('Search')
			.setDesc('Defaults for the "Search Eagle library and embed" command. You can still change them in the search window.')
			.setHeading();

		this.renderSearchFiltersSettings(containerEl);
	}

	private renderCloudSection(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Provider').setHeading();

		new Setting(containerEl)
			.setName('Cloud provider')
			.setDesc('The service images are uploaded to. Only the selected provider is used; its settings appear below.')
			.addDropdown(dropdown => dropdown
				.addOption('r2', 'Cloudflare R2')
				.addOption('imghippo', 'ImgHippo (Free)')
				.addOption('s3', 'Amazon S3')
				.addOption('webdav', 'WebDAV (Synology/NAS)')
				.addOption('custom', 'Custom Server')
				.setValue(this.plugin.settings.activeCloudProvider)
				.onChange(async (value: CloudProviderType) => {
					this.plugin.settings.activeCloudProvider = value;
					await this.plugin.saveSettings();
					this.display();
				}));

		this.renderCloudProviderSettings(containerEl);
	}

	private renderFooter(containerEl: HTMLElement): void {
		containerEl.createEl('hr', { attr: { style: 'margin: 24px 0; border: none; border-top: 1px solid var(--background-modifier-border);' } });
		
		const footerEl = containerEl.createEl('div', { attr: { style: 'text-align: center; color: var(--text-muted); font-size: 12px;' } });
		footerEl.createEl('div', { text: `Eagle Bridge v${this.plugin.manifest.version}`, attr: { style: 'margin-bottom: 8px;' } });
		
		const linksEl = footerEl.createEl('div');
		linksEl.createSpan({ text: 'Corey Struzan · ' });
		const ghLink = linksEl.createEl('a', { text: 'GitHub', href: 'https://github.com/coreyx/obsidian-eagle-bridge' });
		ghLink.setAttr('target', '_blank');

		const creditEl = footerEl.createEl('div', { attr: { style: 'margin-top: 4px;' } });
		creditEl.createSpan({ text: 'Based on ' });
		const upstreamLink = creditEl.createEl('a', { text: 'CMDS Eagle', href: 'https://github.com/johnfkoo951/cmds-eagle' });
		upstreamLink.setAttr('target', '_blank');
		creditEl.createSpan({ text: ' by Yohan Koo' });
	}

	private renderCloudProviderSettings(containerEl: HTMLElement): void {
		const provider = this.plugin.settings.activeCloudProvider;
		const providerContainer = containerEl.createDiv({ cls: 'cloud-provider-settings' });

		switch (provider) {
			case 'imghippo':
				this.renderImgHippoSettings(providerContainer);
				break;
			case 'r2':
				this.renderR2Settings(providerContainer);
				break;
			case 's3':
				this.renderS3Settings(providerContainer);
				break;
			case 'webdav':
				this.renderWebDAVSettings(providerContainer);
				break;
			case 'custom':
				this.renderCustomSettings(providerContainer);
				break;
		}
	}

	private renderR2Settings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Cloudflare R2').setHeading();

		const infoEl = containerEl.createEl('div', { cls: 'setting-item-description cmds-eagle-info-block' });
		infoEl.createEl('p', { text: 'Cloudflare R2 requires a Worker for uploads. Setup:' });
		const r2List = infoEl.createEl('ol');
		r2List.createEl('li', { text: 'Create an R2 bucket in Cloudflare dashboard' });
		r2List.createEl('li', { text: 'Deploy the Eagle Cloud Worker (see plugin docs)' });
		r2List.createEl('li', { text: 'Copy Worker URL and API Key below' });

		new Setting(containerEl)
			.setName('Worker URL')
			.setDesc('Cloudflare Worker URL (must end with .workers.dev)')
			.addText(text => text
				.setPlaceholder('https://eagle-uploader.xxx.workers.dev')
				.setValue(this.plugin.settings.cloudProviders.r2.workerUrl)
				.onChange(async (value) => {
					let url = value.trim();
					if (url && !url.startsWith('http')) {
						url = 'https://' + url;
					}
					url = url.replace(/\/$/, '');
					this.plugin.settings.cloudProviders.r2.workerUrl = url;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('API Key')
			.setDesc('API_KEY from Cloudflare Worker Variables. Choose a secret or create one.')
			.addComponent(el => this.secretPicker(el, this.plugin.settings.cloudProviders.r2.apiKeySecret, async (id) => {
				this.plugin.settings.cloudProviders.r2.apiKeySecret = id;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName('Public URL')
			.setDesc('R2 bucket public URL (starts with pub-)')
			.addText(text => text
				.setPlaceholder('https://pub-xxx.r2.dev')
				.setValue(this.plugin.settings.cloudProviders.r2.publicUrl)
				.onChange(async (value) => {
					this.plugin.settings.cloudProviders.r2.publicUrl = value.trim().replace(/\/$/, '');
					await this.plugin.saveSettings();
				}));
	}

	private renderImgHippoSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('ImgHippo (free image hosting)').setHeading();

		const infoEl = containerEl.createEl('div', { cls: 'setting-item-description cmds-eagle-info-block' });
		infoEl.createEl('p', { text: 'ImgHippo is a free image hosting service. To get your API key:' });
		const ihList = infoEl.createEl('ol');
		const ihLi1 = ihList.createEl('li');
		ihLi1.appendText('Visit ');
		ihLi1.createEl('a', { text: 'imghippo.com', href: 'https://www.imghippo.com/' });
		ihLi1.appendText(' and sign up/login');
		const ihLi2 = ihList.createEl('li');
		ihLi2.appendText('Go to ');
		ihLi2.createEl('a', { text: 'Settings page', href: 'https://www.imghippo.com/settings' });
		ihList.createEl('li', { text: 'Copy your API key and paste it below' });

		new Setting(containerEl)
			.setName('API Key')
			.setDesc('Your ImgHippo API key from the settings page. Choose a secret or create one.')
			.addComponent(el => this.secretPicker(el, this.plugin.settings.cloudProviders.imghippo.apiKeySecret, async (id) => {
				this.plugin.settings.cloudProviders.imghippo.apiKeySecret = id;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName('Test connection')
			.setDesc('Check that an API key has been chosen')
			.addButton(button => button
				.setButtonText('Test')
				.onClick(async () => {
					const config = this.plugin.settings.cloudProviders.imghippo;
					if (!config.apiKeySecret) {
						new Notice('✗ Please choose an API key first');
						return;
					}
					if (!this.readSecretQuietly(config.apiKeySecret)) {
						new Notice(`✗ ${new SecretMissingError(config.apiKeySecret).message}`);
						return;
					}
					new Notice('✓ ImgHippo API key configured');
				}));
	}

	private renderS3Settings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Amazon S3').setHeading();
		
		new Setting(containerEl)
			.setName('Endpoint')
			.setDesc('S3-compatible endpoint URL')
			.addText(text => text
				.setPlaceholder('https://s3.amazonaws.com')
				.setValue(this.plugin.settings.cloudProviders.s3.endpoint)
				.onChange(async (value) => {
					this.plugin.settings.cloudProviders.s3.endpoint = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Region')
			.addText(text => text
				.setPlaceholder('us-east-1')
				.setValue(this.plugin.settings.cloudProviders.s3.region)
				.onChange(async (value) => {
					this.plugin.settings.cloudProviders.s3.region = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Bucket')
			.addText(text => text
				.setPlaceholder('my-bucket')
				.setValue(this.plugin.settings.cloudProviders.s3.bucket)
				.onChange(async (value) => {
					this.plugin.settings.cloudProviders.s3.bucket = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Access Key ID')
			.setDesc('Choose a secret or create one.')
			.addComponent(el => this.secretPicker(el, this.plugin.settings.cloudProviders.s3.accessKeyIdSecret, async (id) => {
				this.plugin.settings.cloudProviders.s3.accessKeyIdSecret = id;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName('Secret Access Key')
			.setDesc('Choose a secret or create one.')
			.addComponent(el => this.secretPicker(el, this.plugin.settings.cloudProviders.s3.secretAccessKeySecret, async (id) => {
				this.plugin.settings.cloudProviders.s3.secretAccessKeySecret = id;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName('Public URL (optional)')
			.setDesc('Custom public URL for accessing uploaded files')
			.addText(text => text
				.setPlaceholder('https://cdn.example.com')
				.setValue(this.plugin.settings.cloudProviders.s3.publicUrl)
				.onChange(async (value) => {
					this.plugin.settings.cloudProviders.s3.publicUrl = value.trim();
					await this.plugin.saveSettings();
				}));
	}

	private renderWebDAVSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('WebDAV').setHeading();
		containerEl.createEl('p', { 
			text: 'Works with Synology NAS, Nextcloud, ownCloud, or any WebDAV server.',
			cls: 'setting-item-description'
		});
		
		new Setting(containerEl)
			.setName('Server URL')
			.setDesc('WebDAV address that uploads are sent to. It requires your login.')
			.addText(text => text
				.setPlaceholder('https://nas.example.com/webdav')
				.setValue(this.plugin.settings.cloudProviders.webdav.serverUrl)
				.onChange(async (value) => {
					this.plugin.settings.cloudProviders.webdav.serverUrl = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Username')
			.setDesc('Choose a secret or create one.')
			.addComponent(el => this.secretPicker(el, this.plugin.settings.cloudProviders.webdav.usernameSecret, async (id) => {
				this.plugin.settings.cloudProviders.webdav.usernameSecret = id;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName('Password')
			.setDesc('Choose a secret or create one.')
			.addComponent(el => this.secretPicker(el, this.plugin.settings.cloudProviders.webdav.passwordSecret, async (id) => {
				this.plugin.settings.cloudProviders.webdav.passwordSecret = id;
				await this.plugin.saveSettings();
			}));

		new Setting(containerEl)
			.setName('Upload path')
			.setDesc('Folder under the Server URL that uploads go into. Created if it does not exist.')
			.addText(text => text
				.setPlaceholder('/eagle-uploads')
				.setValue(this.plugin.settings.cloudProviders.webdav.uploadPath)
				.onChange(async (value) => {
					this.plugin.settings.cloudProviders.webdav.uploadPath = value.trim() || '/eagle-uploads';
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Public URL')
			.setDesc('Address that notes use to display uploaded files. It must work without a login. A Nextcloud public share link (https://host/s/TOKEN) is converted automatically.')
			.addText(text => text
				.setPlaceholder('https://public.example.com')
				.setValue(this.plugin.settings.cloudProviders.webdav.publicUrl)
				.onChange(async (value) => {
					this.plugin.settings.cloudProviders.webdav.publicUrl = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Disable Nextcloud share link conversion')
			.setDesc('Use the Public URL exactly as entered, even when it looks like a Nextcloud share link (https://host/s/TOKEN).')
			.addToggle(toggle => toggle
				.setValue(!!this.plugin.settings.cloudProviders.webdav.disableShareLinkConversion)
				.onChange(async (value) => {
					this.plugin.settings.cloudProviders.webdav.disableShareLinkConversion = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Test connection')
			.setDesc('Check the server login and, for a Nextcloud share, that the Public URL works without a login. Nothing is uploaded.')
			.addButton(button => button
				.setButtonText('Test')
				.onClick(async () => {
					button.setDisabled(true);
					try {
						const provider = new WebDAVProvider(resolveCloudConfig(this.app.secretStorage, this.plugin.settings.cloudProviders.webdav) as ResolvedWebDAVProviderConfig);
						const result = await provider.checkConnection();
						new Notice(`${result.ok ? '✓' : '✗'} ${result.message}`, 8000);
					} catch (error) {
						// A chosen secret with no value here is reported by name, not as a failure to connect
						if (!(error instanceof SecretMissingError)) throw error;
						new Notice(`✗ ${error.message}`, 8000);
					} finally {
						button.setDisabled(false);
					}
				}));
	}

	private renderCustomSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Custom server').setHeading();
		containerEl.createEl('p', { 
			text: 'Configure a custom upload endpoint. Server should accept multipart/form-data with "file" field.',
			cls: 'setting-item-description'
		});
		
		new Setting(containerEl)
			.setName('Upload URL')
			.addText(text => text
				.setPlaceholder('https://your-server.com/upload')
				.setValue(this.plugin.settings.cloudProviders.custom.uploadUrl)
				.onChange(async (value) => {
					this.plugin.settings.cloudProviders.custom.uploadUrl = value.trim();
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName('Public URL')
			.setDesc('Base URL for accessing uploaded files')
			.addText(text => text
				.setPlaceholder('https://cdn.your-server.com')
				.setValue(this.plugin.settings.cloudProviders.custom.publicUrl)
				.onChange(async (value) => {
					this.plugin.settings.cloudProviders.custom.publicUrl = value.trim();
					await this.plugin.saveSettings();
				}));

		this.renderCustomHeaderSettings(containerEl);
	}

	// The custom server's request headers. A header's name is kept in the settings; its value,
	// which usually carries a token, is a secret chosen here and never saved with them.
	private renderCustomHeaderSettings(containerEl: HTMLElement): void {
		const custom = this.plugin.settings.cloudProviders.custom;

		new Setting(containerEl).setName('Request headers').setHeading();
		containerEl.createEl('p', {
			text: 'Sent with every upload, for example an Authorization header. Each value is a secret, so it stays out of the plugin\'s settings file. Removing a header does not delete its secret.',
			cls: 'setting-item-description',
		});

		for (const name of Object.keys(custom.headerSecrets)) {
			new Setting(containerEl)
				.setName(name)
				.addComponent(el => this.secretPicker(el, custom.headerSecrets[name], async (id) => {
					custom.headerSecrets[name] = id;
					await this.plugin.saveSettings();
				}))
				.addExtraButton(button => button
					.setIcon('trash')
					.setTooltip('Remove header')
					.onClick(async () => {
						delete custom.headerSecrets[name];
						await this.plugin.saveSettings();
						this.display();
					}));
		}

		let newName = '';
		new Setting(containerEl)
			.setName('Add header')
			.addText(text => text
				.setPlaceholder('Header name, such as Authorization')
				.onChange(value => { newName = value.trim(); }))
			.addButton(button => button
				.setButtonText('Add')
				.onClick(async () => {
					// The characters HTTP allows in a header name
					if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(newName)) {
						new Notice('✗ Enter a header name using letters, digits and hyphens.');
						return;
					}
					if (newName in custom.headerSecrets) {
						new Notice('✗ That header is already listed.');
						return;
					}
					custom.headerSecrets[newName] = '';
					await this.plugin.saveSettings();
					this.display();
				}));
	}

	private renderSearchFiltersSettings(containerEl: HTMLElement): void {
		const filterContainer = containerEl.createDiv({ cls: 'cmdspace-eagle-settings-filters' });
		
		const scopeSection = filterContainer.createDiv({ cls: 'cmdspace-eagle-settings-filter-section' });
		scopeSection.createEl('div', { text: 'Default search scope', cls: 'cmdspace-eagle-settings-filter-title' });
		const scopeButtons = scopeSection.createDiv({ cls: 'cmdspace-eagle-settings-filter-buttons' });
		
		const scopes: { key: SearchScope; label: string }[] = [
			{ key: 'name', label: 'Name' },
			{ key: 'tags', label: 'Tags' },
			{ key: 'annotation', label: 'Notes' },
			{ key: 'folders', label: 'Folders' },
		];
		
		scopes.forEach(({ key, label }) => {
			const btn = scopeButtons.createEl('button', {
				text: label,
				cls: `cmdspace-eagle-settings-filter-btn ${this.plugin.settings.searchScope.includes(key) ? 'is-active' : ''}`
			});
			btn.addEventListener('click', () => { void (async () => {
				if (this.plugin.settings.searchScope.includes(key)) {
					if (this.plugin.settings.searchScope.length > 1) {
						this.plugin.settings.searchScope = this.plugin.settings.searchScope.filter(s => s !== key);
						btn.removeClass('is-active');
					}
				} else {
					this.plugin.settings.searchScope.push(key);
					btn.addClass('is-active');
				}
				await this.plugin.saveSettings();
			})(); });
		});

		const typeSection = filterContainer.createDiv({ cls: 'cmdspace-eagle-settings-filter-section' });
		typeSection.createEl('div', { text: 'Default file types', cls: 'cmdspace-eagle-settings-filter-title' });
		const typeButtons = typeSection.createDiv({ cls: 'cmdspace-eagle-settings-filter-buttons' });
		
		const hasAllImages = () => SUPPORTED_IMAGE_EXTENSIONS.every(ext => 
			this.plugin.settings.searchFileTypes.includes(ext)
		);
		const hasAllVideos = () => SUPPORTED_VIDEO_EXTENSIONS.every(ext => 
			this.plugin.settings.searchFileTypes.includes(ext)
		);
		const hasAllDocs = () => SUPPORTED_DOCUMENT_EXTENSIONS.every(ext => 
			this.plugin.settings.searchFileTypes.includes(ext)
		);

		const imgBtn = typeButtons.createEl('button', {
			text: 'Images',
			cls: `cmdspace-eagle-settings-filter-btn ${hasAllImages() ? 'is-active' : ''}`
		});
		imgBtn.addEventListener('click', () => { void (async () => {
			if (hasAllImages()) {
				this.plugin.settings.searchFileTypes = this.plugin.settings.searchFileTypes.filter(
					ext => !SUPPORTED_IMAGE_EXTENSIONS.includes(ext as typeof SUPPORTED_IMAGE_EXTENSIONS[number])
				);
				imgBtn.removeClass('is-active');
			} else {
				SUPPORTED_IMAGE_EXTENSIONS.forEach(ext => {
					if (!this.plugin.settings.searchFileTypes.includes(ext)) {
						this.plugin.settings.searchFileTypes.push(ext);
					}
				});
				imgBtn.addClass('is-active');
			}
			if (this.plugin.settings.searchFileTypes.length === 0) {
				this.plugin.settings.searchFileTypes = [...SUPPORTED_IMAGE_EXTENSIONS];
				imgBtn.addClass('is-active');
			}
			await this.plugin.saveSettings();
		})(); });

		const vidBtn = typeButtons.createEl('button', {
			text: 'Videos',
			cls: `cmdspace-eagle-settings-filter-btn ${hasAllVideos() ? 'is-active' : ''}`
		});
		vidBtn.addEventListener('click', () => { void (async () => {
			if (hasAllVideos()) {
				this.plugin.settings.searchFileTypes = this.plugin.settings.searchFileTypes.filter(
					ext => !SUPPORTED_VIDEO_EXTENSIONS.includes(ext as typeof SUPPORTED_VIDEO_EXTENSIONS[number])
				);
				vidBtn.removeClass('is-active');
			} else {
				SUPPORTED_VIDEO_EXTENSIONS.forEach(ext => {
					if (!this.plugin.settings.searchFileTypes.includes(ext)) {
						this.plugin.settings.searchFileTypes.push(ext);
					}
				});
				vidBtn.addClass('is-active');
			}
			if (this.plugin.settings.searchFileTypes.length === 0) {
				this.plugin.settings.searchFileTypes = [...SUPPORTED_IMAGE_EXTENSIONS];
				imgBtn.addClass('is-active');
			}
			await this.plugin.saveSettings();
		})(); });

		const docBtn = typeButtons.createEl('button', {
			text: 'Documents',
			cls: `cmdspace-eagle-settings-filter-btn ${hasAllDocs() ? 'is-active' : ''}`
		});
		docBtn.addEventListener('click', () => { void (async () => {
			if (hasAllDocs()) {
				this.plugin.settings.searchFileTypes = this.plugin.settings.searchFileTypes.filter(
					ext => !SUPPORTED_DOCUMENT_EXTENSIONS.includes(ext as typeof SUPPORTED_DOCUMENT_EXTENSIONS[number])
				);
				docBtn.removeClass('is-active');
			} else {
				SUPPORTED_DOCUMENT_EXTENSIONS.forEach(ext => {
					if (!this.plugin.settings.searchFileTypes.includes(ext)) {
						this.plugin.settings.searchFileTypes.push(ext);
					}
				});
				docBtn.addClass('is-active');
			}
			if (this.plugin.settings.searchFileTypes.length === 0) {
				this.plugin.settings.searchFileTypes = [...SUPPORTED_IMAGE_EXTENSIONS];
				imgBtn.addClass('is-active');
			}
			await this.plugin.saveSettings();
		})(); });
	}

	private renderExtraLinksSettings(containerEl: HTMLElement): void {
		new Setting(containerEl).setName('Eagle Extra Links').setHeading();

		new Setting(containerEl)
			.setName('Use Eagle Extra Links')
			.setDesc('Save Obsidian backlinks, image source links and cloud copy links to the Extra Links plugin in Eagle. When off, Eagle Bridge never contacts it and those links are not saved.')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enableExtraLinks)
				.onChange(async (value) => {
					this.plugin.settings.enableExtraLinks = value;
					this.plugin.extraLinksWarningShown = false;
					await this.plugin.saveSettings();
					this.display();
				}));

		if (!this.plugin.settings.enableExtraLinks) return;

		new Setting(containerEl)
			.setName('Extra Links base URL')
			.setDesc('Address of the Extra Links plugin\'s server in Eagle (default: http://127.0.0.1:41598)')
			.addText(text => text
				.setPlaceholder('http://127.0.0.1:41598')
				.setValue(this.plugin.settings.extraLinksBaseUrl)
				.onChange(async (value) => {
					this.plugin.settings.extraLinksBaseUrl = value.trim() || 'http://127.0.0.1:41598';
					this.plugin.extraLinksWarningShown = false;
					await this.plugin.saveSettings();
				}));

		const statusSetting = new Setting(containerEl)
			.setName('Test connection')
			.setDesc('Checking for the Extra Links plugin…');

		// Shown inline every time the settings open, so a missing plugin is visible without a click
		const check = async (notify: boolean): Promise<void> => {
			const api = new EagleApiService(this.plugin.settings, this.app.secretStorage);
			const health = await api.checkExtraLinks(this.plugin.settings.extraLinksBaseUrl);
			statusSetting.setDesc(`${health.ok ? '✓' : '⚠'} ${health.message}`);
			statusSetting.descEl.toggleClass('cmdspace-eagle-setting-required', !health.ok);
			if (notify) {
				new Notice(`${health.ok ? '✓' : '⚠'} ${health.message}`, 8000);
			}
		};

		statusSetting.addButton(button => button
			.setButtonText('Test')
			.onClick(async () => {
				button.setDisabled(true);
				try {
					await check(true);
				} finally {
					button.setDisabled(false);
				}
			}));

		void check(false);
	}

	private renderMirrorRootFolderSettings(containerEl: HTMLElement, isAskMode: boolean = false): void {
		const toggleDesc = isAskMode
			? 'When using the "Mirror" button in the folder picker, nest the mirrored folder hierarchy under a designated Eagle root folder instead of the library root.'
			: 'Nest the mirrored folder hierarchy under a designated Eagle root folder instead of the library root.';

		new Setting(containerEl)
			.setName('Place mirrored folders under a root folder')
			.setDesc(toggleDesc)
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.enableMirrorRootFolder)
				.onChange(async (value) => {
					this.plugin.settings.enableMirrorRootFolder = value;
					await this.plugin.saveSettings();
					this.display();
				}));

		if (this.plugin.settings.enableMirrorRootFolder) {
			const isConfigured = !!this.plugin.settings.mirrorRootFolder && !!this.plugin.settings.mirrorRootFolderName;
			const descText = isConfigured
				? this.plugin.settings.mirrorRootFolderName
				: 'No folder selected (Required)';

			const rootSetting = new Setting(containerEl)
				.setName('Mirrored root folder')
				.setDesc(descText);

			if (!isConfigured) {
				rootSetting.descEl.addClass('cmdspace-eagle-setting-required');
			}

			rootSetting
				.addButton(button => button
					.setButtonText('Select Folder')
					.onClick(async () => {
						const api = new EagleApiService(this.plugin.settings, this.app.secretStorage);
						const connected = await api.isConnected();
						if (!connected) {
							new Notice('Eagle is not running. Please start Eagle and try again.');
							return;
						}

						const folders = await api.listFolders();
						if (!folders || folders.length === 0) {
							new Notice('No folders found in your Eagle library.');
							return;
						}

						const { flattenEagleFolders, EagleFolderModal } = await import('./modals');
						const flattened = flattenEagleFolders(folders);

						const modal = new EagleFolderModal(this.app, flattened, async (folderId) => {
							const selected = flattened.find(f => f.id === folderId);
							if (selected) {
								this.plugin.settings.mirrorRootFolder = selected.id;
								this.plugin.settings.mirrorRootFolderName = selected.path;
								await this.plugin.saveSettings();
								this.display();
							}
						});
						modal.open();
					}))
				.addButton(button => button
					.setButtonText('Clear')
					.onClick(async () => {
						this.plugin.settings.mirrorRootFolder = '';
						this.plugin.settings.mirrorRootFolderName = '';
						await this.plugin.saveSettings();
						this.display();
					}));
		}
	}
}

// Shows what importing a settings file would change, and imports it only on confirmation.
class SettingsImportModal extends Modal {
	constructor(
		app: App,
		private plan: SettingsImportPlan,
		private currentVersion: string,
		private onConfirm: () => Promise<void>
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl, plan } = this;
		contentEl.empty();
		contentEl.addClass('cmdspace-eagle-import-modal');
		contentEl.createEl('h2', { text: 'Import settings?' });

		const exported = plan.exportedAt ? new Date(plan.exportedAt) : null;
		const when = exported && !isNaN(exported.getTime()) ? `, exported ${exported.toLocaleDateString()}` : '';
		contentEl.createEl('p', {
			text: plan.pluginVersion
				? `This file is from Eagle Bridge ${plan.pluginVersion}${when}.`
				: 'This file has no export details. It looks like a copy of the plugin\'s data file.',
		});

		if (plan.pluginVersion && isNewerVersion(plan.pluginVersion, this.currentVersion)) {
			contentEl.createEl('p', {
				text: `It was made by a newer version than this one (${this.currentVersion}), so it may hold settings this version does not have. Those are skipped.`,
				cls: 'cmdspace-eagle-setting-required',
			});
		}

		// Secrets can differ while every setting matches, so they count as something to import
		const secretCount = Object.keys(plan.secretValues).length;
		const hasWork = plan.changed.length > 0 || secretCount > 0;
		if (plan.changed.length === 0) {
			if (!hasWork) contentEl.createEl('p', { text: 'It matches your current settings, so there is nothing to import.' });
		} else {
			contentEl.createEl('p', {
				text: `${plan.changed.length} ${plan.changed.length === 1 ? 'setting' : 'settings'} will change:`,
			});
			const list = contentEl.createEl('ul', { cls: 'cmdspace-eagle-import-list' });
			for (const path of plan.changed) {
				// Names only: values may be passwords or keys
				list.createEl('li', { text: path });
			}
		}

		contentEl.createEl('p', {
			text: plan.includesSecrets
				? `This file includes the values of ${secretCount} ${secretCount === 1 ? 'secret' : 'secrets'}. They are saved to Obsidian's secret storage.`
				: 'This file has no passwords or API keys. The secrets saved here are kept.',
		});
		if (plan.overwrittenSecrets.length > 0) {
			contentEl.createEl('p', {
				// Ids only: a secret's value is never shown
				text: `These secrets already exist here with a different value and will be replaced: ${plan.overwrittenSecrets.join(', ')}.`,
				cls: 'cmdspace-eagle-setting-required',
			});
		}

		if (plan.ignored.length > 0) {
			contentEl.createEl('p', {
				text: `Skipped, because this version has no such setting or the value is the wrong kind: ${plan.ignored.join(', ')}.`,
				cls: 'cmdspace-eagle-import-skipped',
			});
		}

		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		if (hasWork) {
			const importButton = buttons.createEl('button', { text: 'Import', cls: 'mod-cta' });
			importButton.addEventListener('click', () => {
				importButton.disabled = true;
				void this.onConfirm().then(() => this.close());
			});
		}
		buttons.createEl('button', { text: hasWork ? 'Cancel' : 'Close' })
			.addEventListener('click', () => this.close());
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
