# RoProximity Privacy Policy

**Short version:** RoProximity runs entirely in your browser. It talks only to Roblox's own API servers, keeps everything it learns on your device, and has no analytics, trackers, ads or servers of its own.

## What the extension accesses

| Data | Why | Where it goes |
|---|---|---|
| Public user info (ID, username, display name, verified badge) | To label accounts and detect the official verified badge | Requested from `users.roblox.com`; cached locally |
| Friend **IDs** visible to your signed-in session | To build the connection graph | Requested from `friends.roblox.com`; cached locally |
| Avatar headshot URLs | To show avatars | Requested from `thumbnails.roblox.com`; images load from Roblox's CDN (`*.rbxcdn.com`) |
| The numeric ID of a roblox.com profile you click the button on | To pre-fill Target Search | Passed inside the extension only |

## What it never does

- Never asks for your Roblox password, and never asks you to paste cookies or tokens.
- Never reads, copies, stores or transmits your `.ROBLOSECURITY` cookie. Your browser attaches your existing roblox.com session to requests to `friends.roblox.com` and `users.roblox.com`. The extension has no `cookies` permission and cannot see the cookie.
- Never sends friend requests, follows, messages or changes anything on your account. All requests it makes are reads. Its only POST requests are the read-only batch lookups at `users.roblox.com`.
- Never bypasses privacy settings, hidden friend lists or regional restrictions.
- Never collects real-world identity or location data.
- Never sends your friendship network anywhere except back to your own browser storage. There is no RoProximity server.
- Contains no analytics, telemetry, trackers, advertising or remotely loaded code.

## What is stored on your device

- **IndexedDB:** cached friend lists, profiles and avatar URLs (expire after the cache duration you set; verification status at most 24 h), the current search checkpoint, and your search history (pruned by the retention settings).
- **chrome.storage.sync:** your settings only. If you have Chrome Sync on, these few preferences sync like any other extension setting.
- **chrome.storage.local:** the last username you typed.

You can delete it all at any time: **Settings → Clear cached data / Clear search history**, or remove the extension.

## Permissions

| Permission | Reason |
|---|---|
| `storage`, `unlimitedStorage` | Settings and the local IndexedDB cache/checkpoints, which can be large for deep searches |
| `alarms` | Resume after a rate-limit pause, and wake the worker to continue a saved search |
| Host access to `users.roblox.com`, `friends.roblox.com`, `thumbnails.roblox.com` | The read-only API calls listed above |
| Content script on `www.roblox.com/users/*` profile pages | Adds the optional "Find Connection Path" button (can be disabled) |

## Exports

Exports (JSON / CSV / text) are created locally and saved only where you choose. They contain verified usernames, display names, distances, connection paths, the search timestamp, configuration and completeness, and nothing else.

## Contact

This is an open-source project. Please report privacy concerns through the project's issue tracker.
