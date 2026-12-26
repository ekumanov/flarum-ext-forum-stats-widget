# Forum Stats Widget for Flarum 2.0

A compact widget that displays online users, forum statistics (discussions, posts, users), and the latest registration — with configurable layout options for both desktop and mobile.

## Screenshots

| Desktop — Collapsed | Desktop — Expanded |
|---|---|
| ![Desktop collapsed](screenshots/desktop-inside-toolbar-collapsed.png) | ![Desktop expanded](screenshots/desktop-inside-toolbar-expanded.png) |
| **Mobile — Collapsed** | **Mobile — Expanded** |
| ![Mobile collapsed](screenshots/mobile-inside-toolbar-collapsed.png) | ![Mobile expanded](screenshots/mobile-inside-toolbar-expanded.png) |

## Features

- **Online Users** — Shows avatars of currently online users, sorted by most recently active. The list is internally capped at 500 — high enough that real-world forums never hit it; if they do, the overflow renders as a "+N more" indicator. Users who have hidden their online status are shown as a separate "hidden" count with a dashed circle.
- **Online Guests** — Optional approximate count of unauthenticated visitors browsing the forum, shown as a separate row with a dotted circle below the hidden users. Each guest tab pings a small endpoint that records a hash of the visitor's IP (read from Cloudflare / reverse-proxy headers only when the request genuinely arrives through that proxy, so the value can't be forged) and User-Agent into a short-lived presence map; the displayed count is the number of unique fingerprints that have pinged **at least twice** within the "last seen interval". That second ping is the main defence against automated traffic: a real visitor's tab pings once a minute for as long as it stays open, whereas scrapers render the page once, fire a single ping and never return — counted naively, each of those would occupy the tally for the whole interval. Counting is approximate by design — visitors behind a shared NAT collapse into one, mobile users on rotating IPs may be over-counted, and a visitor who leaves inside a minute is never counted at all — and **no persistent identifier is stored on the visitor's browser**. Search-engine and other bots are additionally excluded by User-Agent, as are implausibly short User-Agent strings that no real browser sends, so the count reflects human visitors rather than crawlers (notably JS-rendering crawlers, which execute the page and would otherwise trip the ping like a real browser). User-Agent filtering alone cannot catch traffic arriving from residential proxies behind a genuine-looking browser UA, which is precisely what the two-ping rule handles. The endpoint is rate-limited per IP, the in-memory map is hard-capped (oldest evicted on overflow), and the count can optionally be merged into the bar's main "online" number.
- **Forum Statistics** — Displays discussion count, post count (comments only, not event rows such as renames), and total user count with plural-aware labels.
- **Latest Registration** — Shows the most recently registered user with their avatar and display name.
- **Expandable Panel** — Compact stats bar with a click-to-expand panel for detailed information.
- **Live Updates** — Widget data auto-refreshes when you navigate back to the forum index (SPA navigation) or bring the browser tab back to the foreground. Combined with event-driven server cache invalidation on discussion / post / user events, stats stay fresh on every page return without a full reload. Desktop and mobile widget instances share one in-flight request, and actors without widget permissions skip the refetch entirely.
- **Presence Heartbeat** — Logged-in users with a focused tab send a small background ping every minute so the online indicator stays accurate even while they read or compose a long reply via the realtime extension without navigating. On the forum index the same ping doubles as a widget refresh (sparse fields, ~500 bytes per ping), so the online users list and stats keep themselves current — near-realtime, no navigation needed. Off the index it's a 92-byte sparse ping. The interval is jittered and the ping backs off automatically if a request fails, so it never adds sustained load. Throttled to one DB write per 3 minutes per user, skipped when the tab is hidden, and disable-able from admin. (Guests don't run this ping — they're counted via the separate presence endpoint described under **Online Guests**.)
- **Configurable Layout** — Choose between a classic sidebar widget or a full-width bar above the discussion list. Full-width mode supports positioning above, inside, or below the toolbar on desktop.
- **Optional FoF Widgets Core support** — With [fof/forum-widgets-core](https://github.com/FriendsOfFlarum/forum-widgets-core) enabled, pick the **Widgets Core** layout and place the stats like any other widget in its layout editor (top/bottom rows or side columns). The tile uses the compact look so it fits next to other widgets. Widgets Core is optional: it is never required or imported, and nothing changes until you choose that layout, so updating on a forum that already runs Widgets Core leaves the bar where it was.
- **Separate Desktop/Mobile Settings** — Independent bar position settings for desktop and mobile views.
- **Stat Toggles** — Each statistic (discussions, posts, users, latest registration) can be individually enabled or disabled from the admin panel.
- **Two-Tier Caching** — Separate caches for privileged users (admins/mods who can see hidden users) and regular users — same display cap, different result sets. Zero database queries on cache hit.
- **Event-Driven Cache Invalidation** — Caches are automatically flushed when discussions, posts, or users are created or deleted, and when a new member confirms their email.
- **Granular Permissions** — Each stat (online users, discussions, posts, users, latest registration) can be independently permission-gated. All default to visible for guests.
- **Accessible** — ARIA labels and roles throughout, screen-reader-friendly counts (e.g. the guest badge announces as "12,345 guests" rather than relying on the visual dotted-vs-dashed distinction), section headings exposed via `role="heading"` for H-key navigation, full keyboard support (Tab to the toggle, Enter to expand, Tab through the panel, Escape to close and return focus to the toggle), and elastic count badges that gracefully degrade to a pill shape for large numbers without overflowing.
- **Fully Localizable** — Every user-facing string flows through locale keys with ICU plural support; no hardcoded English. Translators can add a language by dropping a YAML file alongside `locale/en.yml`.

## Requirements

- **Flarum 2.0** (not compatible with Flarum 1.x)
- **PHP 8.2+**

## Installation

```bash
composer require ekumanov/flarum-ext-forum-widgets
php flarum migrate
php flarum assets:publish
php flarum cache:clear
```

Then enable the extension in the admin panel under **Extensions > Forum Stats Widget**.

> **Note:** Since Flarum 2.0 beta 8 (Laravel 13 upgrade), `php flarum assets:publish` is required after every `composer require` / `composer update` of any extension. Skipping it leaves stale compiled assets and can break the forum until the published assets match the running code.

## Configuration

### Admin Settings

| Setting | Default | Description |
|---------|---------|-------------|
| Widget layout | Full width | Classic sidebar widget or full-width bar above discussions. With FoF Widgets Core enabled, a third option, **Widgets Core**, hands placement to its layout editor (reload the admin page after saving to see the tile there); the bar position settings are then ignored. If Widgets Core is later disabled, the bar falls back to the full-width layout |
| Bar position (desktop) | Inside the toolbar | Where to place the bar relative to the toolbar (full-width only). Options: above, inside, or below |
| Bar position (mobile) | Inside the toolbar | Where to place the bar on mobile. Options: above, inside, or below the toolbar |
| Widget sidebar position | -10 | Controls sidebar position; lower values = further down (classic layout only) |
| Show expand/collapse toggle button | Enabled | Show the chevron button that expands/collapses the details panel. When disabled, the panel is still reachable by clicking the bar (full-bar mode), the online users cell (online-cell and classic modes), or via keyboard on the online cell |
| Expanded panel width (desktop) | Online users cell only | In full-width desktop mode, where the expanded panel anchors. **Online users cell only**: panel drops below the online users count; clicking the online cell expands. **Full bar width**: panel spans the full bar; clicking anywhere on the bar expands |
| Show online users | Enabled | Master toggle for the online users feature |
| Last seen interval (minutes) | 5 | How many minutes since last activity to consider a user online (paired with the presence heartbeat default) |
| Online users cache duration (seconds) | 30 | How long to cache the online users list |
| Enable presence heartbeat | Enabled | Whether logged-in users with a focused tab send a background ping every minute to keep their last-seen timestamp fresh (and on the forum index, also auto-refresh the widget data). Disable for zero background traffic |
| Show online guests | Enabled | Master toggle for guest counting. When on, each guest tab pings a small unauthenticated endpoint and the resulting count appears in the expanded panel as a dotted circle. Disabled when **Show online users** is off |
| Include guests in main online count | Enabled | When on, the bar (and panel section header) sums logged-in members and guests; the breakdown rows still list each component separately. Disabled when either **Show online users** or **Show online guests** is off |
| Show discussions/posts/users/latest | All enabled | Individual toggles for each statistic |
| Statistics cache duration (seconds) | 600 | How long to cache discussion/post/user counts and latest registration |
| Ignore private discussions in count | Disabled | Exclude private discussions from the count |

### Permissions

All permissions default to **Everyone** (including guests):

- **View online users** — See the online users list and count. Also gates the online guests row when guest counting is enabled.
- **View discussions count** — See the discussions statistic
- **View posts count** — See the posts statistic
- **View users count** — See the users statistic
- **View latest registration** — See the latest registered user

### Caching

The extension maintains **two separate online user caches**:

1. **Privileged cache** — For users with the "Always view user last seen time" permission (typically admins and moderators). Includes users who have hidden their online status.
2. **Regular cache** — For all other users. Hidden users are excluded and shown only as a count.

Both caches share a hardcoded ceiling of 500 entries — well above what any real forum sees concurrently. Beyond that the panel falls back to a "+N more" overflow row.

Both caches default to a 30-second TTL. The forum statistics cache (discussions, posts, users, latest registration) has a separate 600-second TTL and is automatically invalidated when content is created or deleted.

## Updating

```bash
composer update ekumanov/flarum-ext-forum-widgets
php flarum migrate
php flarum assets:publish
php flarum cache:clear
```

Then hard-refresh the forum in your browser (Cmd+Shift+R on macOS, Ctrl+Shift+R on Windows/Linux) so it picks up the new CSS/JS.

`assets:publish` is required on Flarum 2.0 beta 8 and later — without it, the compiled CSS/JS on disk can fall out of sync with the running PHP and the forum may fail to render.

If the new version still doesn't appear:

- Confirm the new version is installed: `composer show ekumanov/flarum-ext-forum-widgets | grep versions`
- Check the served cache-buster hash changed: `curl -s https://your-forum/ | grep -oE 'forum\.css\?v=[a-f0-9]+'` — the hash should differ from before the update.
- If you're behind a CDN (e.g. Cloudflare) and the hash changed but you still see old bytes, purge that URL in your CDN.

## Links

- [Packagist](https://packagist.org/packages/ekumanov/flarum-ext-forum-widgets)
- [Discuss](https://discuss.flarum.org/d/38976-forum-stats-widget-with-online-users-too)
- [Report Issues](https://github.com/ekumanov/flarum-ext-forum-widgets/issues)

## License

MIT
