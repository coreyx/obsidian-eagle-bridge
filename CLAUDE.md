# Eagle Bridge

Obsidian plugin that connects the Eagle asset library to a vault: search, embed, add items to Eagle, optional AI naming and tagging, and cloud upload (ImgHippo, R2, S3, WebDAV, a custom server).

Desktop only (the Eagle API is local). Requires Obsidian 1.11.4 or newer, for secret storage. Distributed through GitHub releases and installed with BRAT; it is not in the Community Plugins list.

## Build and test

```bash
npm install
npm run dev          # watch mode
npm run build        # tsc type check, then esbuild production bundle
npm run lint         # eslint src/ (existing sentence-case findings are known; not a gate)
node scratch/test_secrets.js   # regression script for secret storage
```

`main.js` is tracked in git and `npm run build` rewrites it. Don't commit build output with a feature or fix: restore it (`git checkout main.js`) after a build, unless the commit is a release.

To try a build, copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/eagle-bridge/` and reload Obsidian.

## Project structure

```
src/
├── main.ts              # Plugin entry (class CMDSPACELinkEagle): commands, events, load/save settings
├── types.ts             # Interfaces, defaults
├── secrets.ts           # Secret storage: credential table, resolve, migrate
├── api.ts               # Eagle REST API client
├── cloud-providers.ts   # ImgHippo, R2, S3, WebDAV, custom upload
├── ai-providers.ts      # AI providers for names, descriptions and tags
├── modals.ts            # Search, paste and folder modals
├── metadata-card.ts     # Metadata card text
├── clipboard-source.ts  # Source page info from the clipboard
├── fs-utils.ts          # File helpers
├── settings.ts          # Settings tab
└── settings-transfer.ts # Settings export and import
spec/                    # Specs, one folder per piece of work
scratch/                 # test_<name>.js regression scripts
```

## Credentials

No credential is saved in `data.json`. Settings hold the id of an Obsidian secret (`apiKeySecret`, `passwordSecret`, `headerSecrets`, and so on) and values are read from `app.secretStorage` when used, through the helpers in `src/secrets.ts`. When adding a field that holds a credential:

- Add it to the `CREDENTIALS` table with a stable id, store only the id in settings, and use `SecretComponent` for it in the settings tab.
- Resolve it at the moment of use, never save the resolved copy, and let a missing secret fail with `SecretMissingError` before any request is sent.
- Never print or log a secret value, in code, tests or messages. Tests use made-up values.

## Workflow

Work follows the spec workflow in `~/.claude/rules/` (loaded each session): a spec folder under `spec/` for anything beyond a trivial fix, implementation only after the plan says `status: approved`, then `wrap-up`.

- Branches: trunk-based, short-lived `<type>/<name>` branches off `main`.
- Commits: Conventional Commits, with `Spec:`, `Task:` and `Session:` trailers on spec work. The commit email must be the GitHub noreply address.
- Keep private details out of everything committed or published (see the privacy rules): no local paths, other projects, machine or network details, or secrets.

## Release

Releases go through the `prepare-release` skill, and only when the user asks. It derives the version from the commits, bumps `manifest.json` and `versions.json`, and finalizes `CHANGELOG.md` and `RELEASE_NOTES.md`. Pushing a tag is meant to run `.github/workflows/release.yml`, but GitHub Actions is off on this fork, so the release is made by hand: build, then `gh release create <version> main.js manifest.json styles.css --repo coreyx/obsidian-eagle-bridge --verify-tag --notes-file <notes>`. There is no `npm run version` script; the version files are edited by `prepare-release`.
