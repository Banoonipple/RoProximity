# RoProximity — Verified Connection Finder

A Chrome (Manifest V3) extension that finds the **closest officially verified Roblox accounts** in your accessible friend network. Enter your username, press **Find Verified Users**, and RoProximity explores your friends, their friends, and so on, layer by layer. It lists the nearest accounts with the blue verified badge and the friendship chain that reaches each one.

```
Closest verified account: ExampleCreator ✓
Distance: 3 connections
MyAccount → FriendA → FriendB → ExampleCreator ✓
```

It is a **read-only** tool. It never sends friend requests, follows, messages, or changes anything on your account, and everything it learns stays in your browser.

---

## Install (Ubuntu + Google Chrome)

No dependencies or build step are needed to *use* the extension; it ships as plain JavaScript modules.

1. **Get the code**
   ```bash
   git clone https://github.com/Banoonipple/RoProximity.git
   cd RoProximity
   ```
   …or unzip `RoProximity-1.0.0.zip` into a folder.
2. **(Optional) Run the checks and build the ZIP.** Requires Node.js 20 or newer:
   ```bash
   sudo apt install nodejs npm zip      # only if you don't already have them
   npm run package                      # static checks + tests + dist/ folder + ZIP
   ```
3. Open **`chrome://extensions`**.
4. Turn on **Developer mode** (top-right toggle).
5. Click **Load unpacked**.
6. Select the project folder (the one containing `manifest.json`), or `dist/RoProximity` if you ran `npm run package`.
7. Click the puzzle-piece icon in the toolbar and **pin RoProximity**.
8. Make sure you are **signed in to roblox.com in the same browser profile** (see *Authentication* below).
9. Open RoProximity and enter your Roblox username, or leave the box empty to use the signed-in account.
10. Press **Find Verified Users**.

It also works in Chromium, Microsoft Edge (`edge://extensions`), Brave (`brave://extensions`) and Opera (`opera://extensions`) on Windows, macOS and Linux (Chromium 116 or newer).

> **No Roblox account handy?** Turn on **Settings → Offline demo mode**. Searches then run on a synthetic network, with every screen marked **DEMO** and nothing sent to Roblox.

---

## How it works

### Roblox APIs used (validated December 2026)

| Purpose | Endpoint | Auth |
|---|---|---|
| Who is signed in | `GET users.roblox.com/v1/users/authenticated` | browser session |
| Username → ID | `POST users.roblox.com/v1/usernames/users` | none |
| Names + **verification badge** (batches of 100) | `POST users.roblox.com/v1/users` → `hasVerifiedBadge` | none |
| Friend IDs (paginated, 50 per page) | `GET friends.roblox.com/v1/users/{id}/friends/find` | browser session |
| Friend count (sanity check) | `GET friends.roblox.com/v1/users/{id}/friends/count` | browser session |
| Avatar headshots (batches of 100) | `GET thumbnails.roblox.com/v1/users/avatar-headshot` | none |

**What changed on Roblox's side, and how RoProximity handles it:**

- **Profile fields were removed from Friends API responses.** Friend endpoints now return IDs only; `name`, `displayName` and `hasVerifiedBadge` are gone from them. RoProximity reads only `id` from friend lists and gets verification status separately, from the batch users endpoint.
- **Friend lists now require a signed-in session.** Without one, `friends/find` returns `403 "Request Context Failure"` (checked against the live API in December 2026). Roblox has also announced that more Friends endpoints will require authentication on listed dates, with Open Cloud as the supported route for third-party apps. RoProximity treats that 403 as "authentication required" and pauses the search with a clear message. It does not misreport every list as private.
- **Region and privacy restrictions.** Some users' friend lists cannot be read (for example because of local privacy laws, which surface as `400` with error code 1). Those lists are counted as *inaccessible*, and any result that depends on them is labelled *shortest found so far*.

Every endpoint is defined in one place, [`utils/constants.js`](utils/constants.js), and all response parsing lives in [`api/`](api/). If Roblox changes a path or a field, that is the only code that needs updating.

### Authentication

RoProximity uses **the roblox.com session you already have in this browser**. The extension has host permission for `friends.roblox.com` and `users.roblox.com`, so Chrome attaches your existing session to those requests, the same way the Roblox website does. The extension:

- never asks for your password,
- never asks you to paste a cookie or token,
- never reads, stores or transmits `.ROBLOSECURITY` (it has no `cookies` permission, and a static check fails the build if any code touches `document.cookie` or `chrome.cookies`).

Roblox's Open Cloud OAuth is the long-term supported path for third-party apps. It needs a registered app with a client ID and redirect URL, and as of December 2026 the Open Cloud reference lists no endpoint for reading a user's friend list (the friends endpoints there are all cookie-authenticated). So it cannot replace the session-based friends lookup today. If that changes, the adapter in `api/connections.js` can be switched over.

### Search algorithm

- **Layer-synchronous BFS** ([`algorithms/bfs.js`](algorithms/bfs.js)). Each layer first has its verification status checked in batches, and then has its friend lists expanded concurrently with a low concurrency limit. A node's distance is fixed the first time it is seen, so concurrent requests can never produce a wrong distance.
- **Data structures:** FIFO frontier per layer, a visited/distance map, a parent map, an alternative-parents map, shortest-path counts, plus profile, connection and verification caches. Cycles and duplicate IDs are handled by the distance map.
- **Honest certainty.** A result at distance *d* is marked **Shortest path** only if every account in layers 0…*d*−2 had a complete friend list. Otherwise it is marked **Shortest found so far**. A search is **Complete** only within the configured depth and budget, and only if nothing was inaccessible. RoProximity never claims to have searched all of Roblox.
- **Early stop.** Once the requested number of verified accounts has been found at a fully checked depth, nothing deeper can rank higher, so the search stops.
- **Target Search** ([`algorithms/bidirectional-bfs.js`](algorithms/bidirectional-bfs.js)). Roblox friendships are mutual, so the search can run from both accounts at once. It always expands one whole layer of the smaller frontier and takes the best meeting point. That is provably the shortest path whenever every list read was complete.

### Search modes

| Mode | Depth | Default request budget |
|---|---|---|
| Quick | 2 | 400 |
| Standard | 3 | 2,500 |
| Deep | 1–6 (you choose; requires confirming a warning) | your setting (default 2,500) |
| Target | up to 6 chain length | 3,000 |

Friend networks grow exponentially. With 200 friends per person, depth 2 is about 40,000 accounts and depth 3 about 8 million. Deeper searches therefore usually end at the request budget and are labelled **Partial**.

### Rate limits and errors

A central scheduler ([`background/request-scheduler.js`](background/request-scheduler.js)) provides:

- 2 concurrent requests by default (maximum 4) and 15-second timeouts using `AbortController`
- deduplication of in-flight requests
- exponential backoff with jitter for 5xx errors, timeouts and network failures
- `Retry-After` handling for HTTP 429, with a cooldown shared by all requests
- no retries for 400, 401, 403 or 404
- the Roblox CSRF token protocol for POST requests

If Roblox keeps rate-limiting, the search **pauses**, tells you, and resumes automatically after about a minute (this can be turned off). Lost connectivity and expired sessions also pause the search instead of failing silently.

### Persistence (MV3 service-worker lifecycle)

Search state is plain JSON and is checkpointed to IndexedDB every few seconds and on every pause or stop. The checkpoint holds the queue, visited set, distance and parent maps, verified accounts, completed layers and remaining budget. If Chrome suspends the service worker, the next wake-up restores the checkpoint and continues. Wake-ups come from opening the popup or dashboard, or from a once-a-minute `chrome.alarms` watchdog that runs only while a search is active. There are no keep-alive hacks. Closing the popup does not stop a search.

---

## Using it

- **Popup:** account box, mode selector, live counters, request-budget meter, Pause/Resume/Stop, and the 10 closest verified accounts, which appear while the search is still running. Dashed cards are provisional.
- **Dashboard** (grid icon, or *Open Full Dashboard*):
  - **Overview:** 10 statistics, a chart of verified accounts per depth, the live monitor with per-layer status, and the activity log
  - **Verified Accounts:** full cards with avatar, display name and @username, distance, path, number of equally short paths, when verification was checked, Profile / Path / Copy / Alternatives buttons, and filters by distance and name
  - **Connection Map:** SVG graph with zoom (wheel or buttons), drag to pan, click a node to highlight its path, +/− to collapse branches, Fit and Reset. Purple is you, grey is a connection, blue is verified.
  - **Target Search**, **Search History** (view, export, delete), **Settings**, **Diagnostics**
- **On roblox.com:** profile pages get a **Find Connection Path** button, or **Discover Verified Connections** on your own profile. You can turn this off in Settings.
- **Export:** JSON, CSV (protected against spreadsheet formula injection) or plain text. Exports contain usernames, distances, paths, timestamp, configuration and completeness, and nothing else.

---

## Development

```bash
npm test               # 63 unit tests (node:test, no dependencies)
npm run check          # every referenced file exists; no innerHTML/eval/remote scripts/cookie access
npm run icons          # regenerate PNG icons (needs python3-pil)
npm run package        # check + test + dist/RoProximity/ + dist/RoProximity-<version>.zip
```

The tests cover direct, 2nd- and 3rd-degree results, equally short paths, cycles, duplicate IDs, disconnected graphs, large lists against a budget, private lists, missing verification fields, rate limits, auth failures, network interruptions, cancellation, pause/resume, cache expiry, service-worker suspension (checkpoint round-trip in a fresh engine), and false shortest-path claims.

```
manifest.json
background/   service-worker.js · search-manager.js · request-scheduler.js
api/          roblox-api.js · users.js · connections.js · verification.js · thumbnails.js
algorithms/   bfs.js · bidirectional-bfs.js · path-reconstruction.js
storage/      database.js (IndexedDB) · cache.js (TTL cache) · checkpoints.js
demo/         synthetic-graph.js (offline demo + test fixtures)
popup/ dashboard/ settings/ content/ styles/ utils/ assets/icons/ tests/ scripts/
```

## Known limitations

- Friend lists need a signed-in roblox.com session in the same browser profile. Signed-in friend-list retrieval follows Roblox's documented responses, but this build was verified against the live API only anonymously (users, usernames, thumbnails and the signed-out friends responses). Test it with your own account and check **Diagnostics** if anything looks off.
- Roblox may restrict more endpoints over time (see the December 2026 deprecation notices). If an endpoint stops working, the search shows the error and you can update `utils/constants.js` and `api/`.
- Hidden or region-restricted friend lists are never bypassed, so some real connections may be invisible.
- Results describe only the part of the network RoProximity could read within your limits.

See [PRIVACY.md](PRIVACY.md) for exactly what is stored and sent.
