# DSH Session Vault

[中文](README.md) · [English](README.en.md)

An open-source session-management plugin for **DeepSeek Harness (DSH) `^0.4.0-rc.2`**. It brings active sessions, archived sessions, and a recoverable trash area into one settings page without registering model tools, changing Router presets, or injecting into the page DOM.

> **Default language: Chinese**　[切换到中文](README.md)

## Contents

- [Features](#features)
- [Compatibility](#compatibility)
- [Installation](#installation)
- [Usage](#usage)
- [Data and security](#data-and-security)
- [Troubleshooting](#troubleshooting)
- [Development and testing](#development-and-testing)
- [Architecture](#architecture)
- [License](#license)

## Features

### 1. One place for three session states

The plugin adds **Sidebar → Session Vault** (also reachable from **Settings → Session Vault**) with three tabs:

- **Active**: sessions that are not archived;
- **Archived**: sessions hidden from the normal view but still retained;
- **Trash**: session records moved out of the primary session directory while remaining recoverable.

### 2. Search and batch actions

Search by title, session ID, or working directory. Select the current results and batch archive, unarchive, move to trash, restore, or permanently purge them. Running sessions are marked and blocked from destructive actions.

### 3. Recoverable deletion

Moving a session to trash is not immediate destruction. The plugin moves only the DSH-owned session-record directory into a dedicated trash directory and stores its original path, title, size, and archive state. Restore moves it back to the original location. If that location already contains a same-name record, the plugin refuses to overwrite it.

### 4. No arbitrary trash limit

The plugin never deletes old entries just because the trash reaches a fixed count. The practical limit is available disk space, and cleanup remains an explicit user decision.

### 5. Confirmed purge with crash recovery

Permanent purge is available only for trash entries and requires an explicit confirmation. The Host uses a two-phase flow—stage, commit metadata, then remove files. If DSH exits in the middle, the next startup reconciles the staging directory and either restores or completes the pending operation.

The removal step releases the live session and deletes its records *before* clearing the archive flag and indexes. DSH merges persisted and in-memory sessions: deleting files alone does not remove an already loaded session, which would reappear as an ungrouped session when its archive flag is cleared.

Snapshot reconciliation and mutations share a serial queue, so a refresh cannot observe a half-finished transaction. If releasing the session fails, the archive flag and retry directory are retained and the operation reports `purge-pending` rather than success. The staging directory is removed only after every cleanup step finishes.

### 6. Workspace files are left alone

Permanent purge removes DSH session persistence and the related projection-cache row only. It does not remove workspace source code, downloads, build outputs, or other files created by the user.

### 7. Small integration surface

- No model tools;
- No model-visible prompt section;
- No DOM injection;
- No changes to Router Standard/Spec, model endpoints, search plugins, visual plugins, or skills;
- Host API accepts only loopback, same-origin requests.

### 8. Orphaned state reconciled automatically

Archive flags and cached session titles are keyed by session id and kept indefinitely. When a session is removed outside this plugin (a manually deleted record directory, for example), those keys linger and stay completely invisible in the UI. The typical symptom is an **Archived** count of 0 while a pile of archive flags remains, with archived sessions nowhere to be found in the vault.

The plugin reconciles those keys against one successful session listing **at startup and on every snapshot read**, dropping the ones whose sessions no longer exist. A session deleted externally while DSH is running is therefore cleaned up the next time the vault page is opened — no restart required.

If that listing fails, reconciliation is skipped entirely and retried later. It never degrades into deleting whatever cannot be read, which would turn a single storage fault into a wiped archive state.

Sessions sitting in the trash have been moved out of the sessions directory and therefore never appear in a listing, but they are managed by the plugin and remain restorable, so they are excluded from reconciliation. Without that exemption, the archive flag applied when a session is trashed would be wiped immediately and the session would pop back into the sidebar.

Live sessions are also retained: absence from disk alone does not prove that a session is gone. This protects committed purges whose in-memory cleanup failed and is waiting for a retry.

## Compatibility

| Component | Requirement |
| --- | --- |
| DSH | `^0.4.0-rc.2` (see `engines.dsh` in `package.json`) |
| Node.js | `22.19+` or `24+` |
| Profile | `web` |
| Storage | DSH Web's default JSON storage/domain composition |
| Persistence | A `sessionPersistence` provider that exposes an independent record path |

Archive and unarchive use the public `workspaceRegistry.archiveSession()` / `unarchiveSession()` API; live-session eviction understands both the 0.2.x `announcing` flag and the 0.3.0 `announcement` state. With a custom persistence backend that cannot locate an independent session directory, the plugin rejects the operation instead of guessing a path or deleting unknown files.

DSH `0.4.0-rc.1` compatibility: after `Workspace.path` was removed this plugin only uses `workspaceRegistry.list()` fields `id` / `title` / `sessionIds`, plus `Workspace.detachSession()`, `archivedSessionIds`, `archiveSession()`, and `unarchiveSession()`, all of which remain. The `sessions.liveEntryFor()` / `entry.detach()` private seam and the `session_projcache` table keep the same shape in rc.1; `lib/` was rebuilt against rc.1 dependencies and passes typecheck, unit tests, smoke, and integration tests.

DSH `0.4.0-rc.2`: `engines.dsh` is raised to `^0.4.0-rc.2` and the local DSH dependencies move to rc.2; rc.2 changes none of the host APIs used here (`Workspace` / `workspaceRegistry` / `sessions.liveEntryFor` / `session_projcache` keep the same shape), and `lib/` was rebuilt against rc.2 dependencies and passes typecheck, unit tests, smoke, and integration tests without source changes.

## Installation

### Install from the plugin page (recommended)

DSH plugin page → Discover → Add index source (`https://fujunchao.github.io/dsh-plugins/index.json`) → install "Session Vault", then restart DSH.

### Install a local development link

```bash
dsh plugin --profile web add 'link:~/.dsh/plugins/dsh-session-vault'
```

Restart DSH afterwards (reopen the Web service or the desktop app; restart the service if it runs under systemd).

### Verify the installation

```bash
dsh plugin --profile web list
```

The list should contain:

```text
dsh-session-vault
```

Then open **Sidebar → Session Vault** (or **Settings → Session Vault**). This is a normal DSH Host/Client plugin and is **not managed by `dsh-super-injector`**. Therefore, “0 injected plugins” in the Super Injector page is expected and does not mean the plugin failed to load.

## Usage

### Archive a session

1. Open **Sidebar → Session Vault → Active** (or **Settings → Session Vault → Active**);
2. Select one or more sessions;
3. Click **Archive**.

Archiving changes DSH visibility/workspace state only; it does not delete the record. To show it again, open **Archived** and click **Unarchive**.

### Move sessions to trash

1. Select sessions in **Active** or **Archived**;
2. Click **Move to trash**;
3. Wait for the operation to finish.

Running sessions and sessions without a safely locatable persistence directory are never force-deleted; end the session before retrying. A session that is merely open and idle in the Web UI can be deleted directly: DSH exposes no way to close an individual session instance, so refusing on that basis alone would make sessions nearly impossible to clean up in normal use.

### Restore a session

1. Open the **Trash** tab;
2. Select the session;
3. Click **Restore**.

The original directory and archive state are restored. If the original location is occupied, restore fails without overwriting either copy.

### Permanently purge

1. Select entries in **Trash**;
2. Click **Permanently purge**;
3. Read the warning and check the acknowledgement box;
4. Confirm the operation.

This operation is irreversible and applies only to DSH session records already in the trash. Review the conversation before purging if you may need it later.

### Search and batch actions

The search box matches:

- Session title;
- `session-...` ID;
- Working-directory path.

**Select all current results** is scoped to the current tab and filter; it does not accidentally select entries in another tab.

The action bar is pinned to the bottom of the list and stays visible while scrolling, so a long list no longer has to be scrolled back down to act on a selection.

## Data and security

### File locations

| Path | Purpose |
| --- | --- |
| `~/.dsh/storages/dsh_session_vault.json` | Trash metadata (created after the first stored entry) |
| `~/.dsh/session-vault/trash/<session-id>/` | Recoverable session-record directory |
| `~/.dsh/session-vault/purging/<session-id>/` | Transaction staging directory for permanent purge |
| `~/.dsh/sessions/` | Original DSH session records maintained by DSH |

The repository contains no API keys, model endpoints, or credentials. It does not read or upload the search plugin's credentials, and its fixtures/tests contain no user session data.

### Host API boundary

The internal API prefix is `/dsh-session-vault/api`:

- `GET /snapshot`: read the session and trash snapshot;
- `POST /batch`: execute a batch action with `{ "action": "...", "sessionIds": [...] }`.

These are not public APIs. The plugin validates the remote address, `Host`, `Origin`, and Fetch Metadata and accepts only same-origin loopback requests. Since DSH 0.3.0, routes registered through `webServer.register` require host authentication by default (`auth: 'required'`), and this plugin keeps that default: a same-origin `fetch` from the DSH Web page carries the login cookie automatically, while a curl/script call to `/dsh-session-vault/api` needs the DSH login cookie or the host rejects it with 401/403/503 before the plugin handler runs. Do not expose the DSH Web port to the public Internet or an untrusted LAN.

## Troubleshooting

### “Session Vault” is missing from Settings

1. Confirm `dsh-session-vault` appears in `dsh plugin --profile web list`;
2. Restart the DSH Web service;
3. Hard-refresh the browser settings page;
4. Inspect `journalctl -u dsh-web.service -n 100` for loader errors.

### Super Injector shows zero plugins

This is expected. The plugin is mounted through the profile's standard bundle, not the Super Injector directory-injection list. Use **Settings → Plugins → Plugin list** (look for `session-vault`) and **Settings → Session Vault** as the authoritative checks.

### A session cannot be moved to trash

The session may still be running, or the persistence backend may not expose an independent directory. End the session, then retry. The plugin deliberately never guesses a path from a delete request. Note that a session merely being open in the Web UI no longer blocks deletion, so there is no need to restart DSH for that.

### `cannot get property "storageDomain" without inject`

This indicates an old bundle or stale entry metadata. Reinstall from the plugin page and restart DSH:

```bash
dsh plugin --profile web remove dsh-session-vault
```

Then install "Session Vault" again from the DSH plugin page and restart DSH.

### A purging directory remains after a purge

Do not remove `purging/<session-id>` by hand. On the next DSH startup the plugin scans the staging directory and completes or rolls back the unfinished transaction. If it still fails, preserve the logs and open an Issue.

### Purged sessions reappear under Ungrouped

Older builds could delete only the files, or fail to release the live session with `cannot get property "sessions" without inject` because the service dependency was not declared. Snapshot reconciliation then cleared its archive flag, exposing the remaining in-memory session.

After updating, rebuild `lib/` and restart DSH to load the new entry metadata and release leftovers from the previous process. Refreshing the page or changing only the TypeScript source does not update the Host plugin.

## Development and testing

```bash
git clone https://github.com/fujunchao/dsh-plugins.git
cd dsh-plugins/plugins/dsh-session-vault
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` runs:

1. TypeScript type checking;
2. Vitest unit tests;
3. Host/Client builds;
4. Host/Client bundle smoke tests;
5. Host integration regressions using real Cordis plugin injection, SessionStore, and HTTP purge/restore flows.

Integration tests use a temporary `DSH_HOME` and never purge real sessions. To additionally exercise the installed host's actual session-query implementation:

```bash
DSH_TEST_HOST_ROOT="$HOME/.dsh/profiles/web" pnpm integration
```

Source layout:

```text
src/index.ts       Host plugin, API, and filesystem transactions
src/client.tsx     Management UI (sidebar panel + settings page + plugin card)
src/core.ts        Path, session-ID, and request-boundary validation
src/contract.ts    Shared Host/Client types
tests/             Unit and bundle smoke tests
lib/               Built artifacts loaded by DSH and shipped in releases
```

Run the build after changing the TypeScript sources. DSH loads the built `lib/` artifacts; it does not execute the TypeScript source directly.

## Architecture

The plugin has two standard entry points:

- **Host**: injects `webServer`, `sessionPersistence`, `sessions`, `workspaceRegistry`, `agents`, and `storageDomain` for the API, live-session release, and safe session-directory operations;
- **Client**: injects DSH slots, locale, sessions, and workspaces, and registers `sidebar.panellist` + `main` (Sidebar → Session Vault) and `settings.section` (Settings → Session Vault), both opening the same page.

There is no model-tool entry point and no Super Injector-specific entry point.

## License

[MIT License](LICENSE)

Issues and pull requests are welcome. Remove conversation content, API keys, credentials, and private paths before sharing diagnostics.
