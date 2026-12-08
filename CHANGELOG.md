# Changelog

Fork-only changes, newest first. Upstream VRCX changes are not listed here.

## v20261114.16.0 (2026-12-08)

The server container must be redeployed for this release.

### Requires a server redeploy

- Keep other callers' statements out of an open transaction in the SQLite time-slicer ([#37](https://github.com/WentTheFox/VRCX-Headless/pull/37)) by [@matty](https://github.com/matty)
- Shut down when the write lock is lost, and refresh it from a worker thread ([#38](https://github.com/WentTheFox/VRCX-Headless/pull/38)) by [@matty](https://github.com/matty)
- Relay a settings write with its decoded value, not its RPC wire encoding ([#39](https://github.com/WentTheFox/VRCX-Headless/pull/39)) by [@matty](https://github.com/matty)
- Share the batched cache writer and the updater's version comparison ([#40](https://github.com/WentTheFox/VRCX-Headless/pull/40)) by [@matty](https://github.com/matty)
- Count whole sessions in the Activity heatmap and overlap ([#41](https://github.com/WentTheFox/VRCX-Headless/pull/41)) by [@GNimrodG](https://github.com/GNimrodG)
- Leave an undefined value out of a relayed settings write (75f2fd7)
- Name users in a failed public_user_cache write's warning again (7c454d6)
- Scope transaction ownership to the database call that began it (d94f0f2)
- Fence the database when the write lock is lost, and stop the heartbeat cleanly (a18dcdd)
- Keep the 8 h cap for guessed session lengths, and rebuild old activity caches (198ea70)
- Keep upstream's 24 h for the still-running last game-log row (4009c74)

## v20261114.15.0 (2026-12-07)

The server container must be redeployed for this release.

### Requires a server redeploy

- Accept only own keys as RPC targets and API key scopes ([#29](https://github.com/WentTheFox/VRCX-Headless/pull/29)) by [@matty](https://github.com/matty)
- Keep a startup backup from before the damage through a restart loop ([#30](https://github.com/WentTheFox/VRCX-Headless/pull/30)) by [@matty](https://github.com/matty)
- Start the polling daemon only once per process ([#31](https://github.com/WentTheFox/VRCX-Headless/pull/31)) by [@matty](https://github.com/matty)
- Match a client's feed write to the server's by caller, not by its clock ([#32](https://github.com/WentTheFox/VRCX-Headless/pull/32)) by [@matty](https://github.com/matty)
- Carry Map, Set and undefined arguments over RPC, and raise the RPC body cap ([#34](https://github.com/WentTheFox/VRCX-Headless/pull/34)) by [@matty](https://github.com/matty)
- Hold the single-writer lock between containers on one data volume ([#35](https://github.com/WentTheFox/VRCX-Headless/pull/35)) by [@matty](https://github.com/matty)
- Answer an oversize RPC body after draining it (a9e75da)

### Client-only changes

- Check every update download in the main process before installing it ([#33](https://github.com/WentTheFox/VRCX-Headless/pull/33)) by [@matty](https://github.com/matty)

## v20261114.14.0 (2026-12-06)

The server container must be redeployed for this release.

### Requires a server redeploy

- Sync upstream master (21 upstream commits)
- Replace the dead VRCX Updater section with the fork changelog (0f84512)
- Copy CHANGELOG.md into the image's web build stage (708d346)
- Declare @dnd-kit/dom, which upstream imports but does not list (a9a211e)

## v20261114.13.0 (2026-12-06)

The server container must be redeployed for this release.

### Requires a server redeploy

- Only filter the TTS voice list on Linux hosts ([#22](https://github.com/WentTheFox/VRCX-Headless/pull/22)) by [@GNimrodG](https://github.com/GNimrodG)
- Keep the seen_avatars backfill off the event loop ([#23](https://github.com/WentTheFox/VRCX-Headless/pull/23)) by [@matty](https://github.com/matty)
- Answer the feed duplicate check from memory, not a table scan ([#24](https://github.com/WentTheFox/VRCX-Headless/pull/24)) by [@matty](https://github.com/matty)
- Write the user and entity caches in batches off the event loop ([#25](https://github.com/WentTheFox/VRCX-Headless/pull/25)) by [@matty](https://github.com/matty)
- Time-slice window.SQLite so upstream loops cannot hold the event loop ([#26](https://github.com/WentTheFox/VRCX-Headless/pull/26)) by [@matty](https://github.com/matty)
- Clamp the zoom field to the level that is actually applied (9361ecf)
- Compare feed-dedup values the way SQLite's IS did, and document the restart gap (81594f3)
- Flush the SQLite time-slicer's queue on shutdown (dad629b)

### Client-only changes

- Make the status bar zoom work on the Electron client ([#21](https://github.com/WentTheFox/VRCX-Headless/pull/21)) by [@GNimrodG](https://github.com/GNimrodG)

