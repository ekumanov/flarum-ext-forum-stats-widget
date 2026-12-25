import app from 'flarum/forum/app';
import { extend } from 'flarum/common/extend';
import Forum from 'flarum/common/models/Forum';
import Model from 'flarum/common/Model';
import Avatar from 'flarum/common/components/Avatar';
import username from 'flarum/common/helpers/username';
import formatNumber from 'flarum/common/utils/formatNumber';
import extractText from 'flarum/common/utils/extractText';
import Link from 'flarum/common/components/Link';
import Tooltip from 'flarum/common/components/Tooltip';
import IndexPage from 'flarum/forum/components/IndexPage';
import IndexSidebar from 'flarum/forum/components/IndexSidebar';
import Component from 'flarum/common/Component';

// Shared promise so stacked widgets (desktop + mobile) coalesce into one fetch.
let inflightRefresh = null;

// Cheap check: does the current actor have any visible widget data on the forum resource?
// Permission/visibility gating happens server-side (ForumResourceFields), so if none of these
// attributes were serialized on initial load, the actor has no reason to refetch. Skipping
// saves a round-trip for guests who've been denied all widget fields.
function hasVisibleWidgetData() {
    const f = app.forum;
    if (!f) return false;
    if (f.attribute('canViewOnlineUsers')) return true;
    if (f.attribute('forumStatsDiscussionsCount') != null) return true;
    if (f.attribute('forumStatsPostsCount') != null) return true;
    if (f.attribute('forumStatsUsersCount') != null) return true;
    try { if (f.latestRegisteredUser()) return true; } catch (e) {}
    return false;
}

// Resolves true when the forum data arrived, false when the request failed
// (never rejects, so navigation refreshes stay quiet). The heartbeat uses the
// value to drive its backoff.
function refreshForumData() {
    if (!hasVisibleWidgetData()) return Promise.resolve(true);
    if (inflightRefresh) return inflightRefresh;
    // Flarum 2.0's ForumResource is a singleton keyed at /api/forums (no /:id),
    // so we call the 2-arg form of Store.find — passing an id would hit /api/forums/1 and 404.
    // Sparse fields[users] keeps the included user objects to ~180 bytes each instead of
    // the ~2.9 KB Flarum + extensions would otherwise serialize per user.
    inflightRefresh = app.store
        .find('forums', {
            include: 'onlineUsers,latestRegisteredUser',
            'fields[users]': 'username,displayName,avatarUrl,slug',
        })
        .then(() => true, () => false)
        .then((ok) => {
            inflightRefresh = null;
            m.redraw();
            return ok;
        });
    return inflightRefresh;
}

// === Presence heartbeat ===
// Periodically pings the forum resource so Flarum's auth middleware refreshes
// last_seen_at, keeping users on long-lived tabs visible in the online widget.
// On the index page (with the widget mounted) the same tick also fetches fresh
// widget data — one round trip covers both jobs. Off-index, it's just a sparse
// ping. Server cost is bounded by core's 180s LAST_SEEN_UPDATE_DIFF write throttle.
//
// For guests, the auth middleware doesn't apply, so we POST to a dedicated
// endpoint that records IP+UA fingerprint into a TTL'd presence map. Same tick
// also refreshes widget data on the index so the guest count updates live.
const HEARTBEAT_INTERVAL_MS = 60000;
// Ceiling for the exponential backoff applied after consecutive failures. A
// heartbeat is a background convenience; if the endpoint is unreachable or
// rate-limiting us we slow to a ping every few minutes rather than hammering
// it once a minute indefinitely — the behaviour that, before the route was
// CSRF-exempt, turned stale-token tabs into a perpetual 400 storm.
const HEARTBEAT_MAX_BACKOFF_MS = 10 * 60 * 1000;

let heartbeatTimer = null;
let heartbeatStopped = false;
let heartbeatFailures = 0;
let heartbeatInFlight = false;

// Schedule the next tick. Baseline cadence is HEARTBEAT_INTERVAL_MS with ±10%
// jitter so a burst of tabs opened together (or reconnecting after an outage)
// don't all ping on the same instant. After consecutive failures the delay
// grows exponentially up to the cap; the first success resets it.
function scheduleNextHeartbeat() {
    if (heartbeatStopped) return;
    if (heartbeatTimer) {
        clearTimeout(heartbeatTimer);
        heartbeatTimer = null;
    }
    const base = heartbeatFailures > 0
        ? Math.min(HEARTBEAT_INTERVAL_MS * Math.pow(2, heartbeatFailures), HEARTBEAT_MAX_BACKOFF_MS)
        : HEARTBEAT_INTERVAL_MS;
    const delay = base * (0.9 + Math.random() * 0.2);
    heartbeatTimer = setTimeout(runHeartbeat, delay);
}

// Fire one heartbeat, then reschedule once it settles. A real failure (network
// error, 429, 5xx) grows the backoff; success resets it; a skipped tick (hidden
// tab, feature off, on-index member) leaves it untouched. The in-flight guard
// keeps rapid visibility toggling from stacking overlapping requests.
function runHeartbeat() {
    if (heartbeatInFlight) return;
    heartbeatInFlight = true;

    let outcome;
    try {
        outcome = fireHeartbeat();
    } catch (e) {
        outcome = Promise.resolve('skip');
    }

    Promise.resolve(outcome)
        .then(
            (result) => { if (result !== 'skip') heartbeatFailures = 0; },
            () => { if (heartbeatFailures < 10) heartbeatFailures++; }
        )
        .then(() => {
            heartbeatInFlight = false;
            scheduleNextHeartbeat();
        });
}

// Ping immediately and reset the schedule (used when a tab returns to the
// foreground). Clears any pending timer first so only one is ever live.
function triggerHeartbeatNow() {
    if (heartbeatTimer) {
        clearTimeout(heartbeatTimer);
        heartbeatTimer = null;
    }
    runHeartbeat();
}

function fireHeartbeat() {
    // Returns a promise: resolves with 'skip' when no ping was sent, resolves on
    // success, rejects on a real failure so runHeartbeat can back off. The outer
    // try/catch is a safety net — a heartbeat must never break the forum even if
    // app.session/app.forum are in an unexpected state.
    try {
        if (heartbeatStopped) return Promise.resolve('skip');
        if (document.visibilityState !== 'visible') return Promise.resolve('skip');
        if (!app.forum || !app.forum.attribute('forumStatsEnableHeartbeat')) return Promise.resolve('skip');

        const isAuthenticated = !!(app.session && app.session.user);
        const onIndex = app.current && app.current.get && app.current.get('routeName') === 'index';

        if (isAuthenticated) {
            if (onIndex && hasVisibleWidgetData()) {
                // Combined call: refresh widget data; auth middleware updates last_seen_at as a side effect.
                // Its real outcome feeds the backoff: a failure grows it, a success resets it.
                return refreshForumData().then((ok) => {
                    if (!ok) throw new Error('forum refresh failed');
                });
            }

            // Off-index or no widget permissions: pure sparse ping just to bump last_seen_at.
            return app.request({
                method: 'GET',
                url: app.forum.attribute('apiUrl') + '/forums',
                params: { 'fields[forums]': 'id' },
                background: true,
                errorHandler: () => {},
            }).catch((err) => {
                // 401 means the session is gone — stop firing rather than spam.
                if (err && err.status === 401) {
                    heartbeatStopped = true;
                    if (heartbeatTimer) {
                        clearTimeout(heartbeatTimer);
                        heartbeatTimer = null;
                    }
                    return 'skip';
                }
                throw err;
            });
        }

        // Guest path. Only fires when the admin has opted into guest counting —
        // `forumStatsShowOnlineGuests` is the master switch and is permission-gated
        // server-side, so this also auto-disables for guests denied online-users.
        if (!app.forum.attribute('forumStatsShowOnlineGuests')) return Promise.resolve('skip');

        const ping = app.request({
            method: 'POST',
            url: app.forum.attribute('apiUrl') + '/forum-widgets/guest-heartbeat',
            background: true,
            errorHandler: () => {},
        });

        // Refresh widget data on the index so the guest count visibly updates
        // without waiting for a full page reload.
        if (onIndex && hasVisibleWidgetData()) {
            refreshForumData();
        }

        return ping;
    } catch (e) {
        return Promise.resolve('skip');
    }
}

// "58K", "1.2M" — locale-aware, used on mobile only when full numbers can't fit.
function compactNumber(n) {
    try {
        return new Intl.NumberFormat(app.data.locale, { notation: 'compact', maximumFractionDigits: 1 }).format(n);
    } catch (e) {
        return formatNumber(n);
    }
}

// Narrowest details panel in the phone toolbar: an avatar and a typical username
// without an ellipsis.
const PANEL_MIN_WIDTH = 260;

// Narrowest that core's search button may get to make room for ours: its icon,
// its padding and the first few letters of the query.
const QUERY_MIN_WIDTH = 90;

class CompactForumWidget extends Component {
    oninit(vnode) {
        super.oninit(vnode);
        this.expanded = false;
        this.boundDocClick = this.onDocumentClick.bind(this);
        this.boundDocKeydown = this.onDocumentKeydown.bind(this);
        this.boundVisChange = () => {
            if (document.visibilityState === 'visible') refreshForumData();
        };
    }

    oncreate(vnode) {
        super.oncreate(vnode);
        // Capture phase on window: runs before any link or Mithril handler, so an
        // outside click can be swallowed (see onDocumentClick).
        window.addEventListener('click', this.boundDocClick, true);
        document.addEventListener('keydown', this.boundDocKeydown);
        document.addEventListener('visibilitychange', this.boundVisChange);

        if (this.attrs.viewport === 'mobile') {
            this.fitKey = null;
            this.fitStats();
            const bar = this.element.querySelector('.CompactWidget-bar');
            if (bar && typeof ResizeObserver !== 'undefined') {
                this.resizeObserver = new ResizeObserver(() => this.fitStats());
                this.resizeObserver.observe(bar);
                // A squeezed bar has a fixed width, so watch the row as well.
                if (this.attrs.position === 'inside-toolbar') this.resizeObserver.observe(this.element.parentElement);
            }
            if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { this.fitKey = null; this.fitStats(); });
        }
    }

    onupdate(vnode) {
        super.onupdate(vnode);
        if (this.attrs.viewport === 'mobile') this.fitStats();
    }

    onremove(vnode) {
        super.onremove(vnode);
        if (this.attrs.viewport === 'mobile') this.unsqueeze();
        window.removeEventListener('click', this.boundDocClick, true);
        document.removeEventListener('keydown', this.boundDocKeydown);
        document.removeEventListener('visibilitychange', this.boundVisChange);
        if (this.resizeObserver) this.resizeObserver.disconnect();
    }

    /**
     * Mobile bar: use the room there is, and fit the counts instead of
     * truncating them with an ellipsis. Each step is tried in turn, stopping at
     * the first that fits:
     *   - roomy (a tablet in portrait still gets the mobile bar): the desktop
     *     look, every count in its own cell with its label (data-roomy="cells"),
     *     then online/members merged but still labelled (data-roomy="labels").
     *     The markup for these is always there and CSS shows it, so the choice
     *     is made before the first paint, without a redraw;
     *   0. full numbers, shrinking in half-pixel steps from 12px to 11px;
     *   1. compact numbers ("58K"), 12px down to 10px — bigger text is
     *      preferred over every digit;
     *   2. as 1, but the merged "online/members" cell shows only the online
     *      count (the members total stays in its aria-label and the panel).
     * Only if even the last step doesn't fit does the CSS ellipsis remain.
     *
     * Exception: during a search, core's phone toolbar widens its search button
     * to show the query, which can leave this bar a sliver of a few pixels. If
     * the counts don't fit then, or the toolbar has wrapped onto a second row,
     * the bar becomes an icon button (data-squeezed="button") whose panel spans
     * the toolbar and lists the counts.
     */
    fitStats() {
        const el = this.element;
        const bar = el && el.querySelector('.CompactWidget-bar');
        // Hidden instance (display:none at this breakpoint) measures 0 wide — nothing to fit.
        if (!bar || bar.clientWidth === 0) return;

        // Measure the room the bar would have, not the button it may now be.
        const squeezed = el.dataset.squeezed;
        const searchMax = el.parentElement.style.getPropertyValue('--cw-search-max');
        this.unsqueeze();
        // A wider bar (rotation, a sibling button gone) may fit an earlier step again.
        const width = bar.clientWidth;
        if (this.fitLevel && width > this.fitWidth) {
            this.fitWidth = width;
            this.fitLevel = 0;
            m.redraw();
            return;
        }
        this.fitWidth = width;

        const spans = Array.from(el.querySelectorAll('.CompactWidget-stat > span'));
        const searching = this.attrs.position === 'inside-toolbar' && app.search.state.getValue();
        // el's own width as well: a crushed bar's clientWidth stops at its padding.
        // And the step: without a merged cell, steps 1 and 2 have the same text.
        const key = [this.fitLevel || 0, width, el.offsetWidth, el.parentElement.clientWidth, searching].join('|') + '|' + spans.map((s) => s.textContent).join('|');
        if (key === this.fitKey) {
            if (squeezed) el.dataset.squeezed = squeezed;
            if (searchMax) el.parentElement.style.setProperty('--cw-search-max', searchMax);
            this.placePanel();
            return;
        }
        this.fitKey = key;

        const overflows = () => spans.some((s) => s.scrollWidth > s.clientWidth);

        el.style.removeProperty('--cw-stat-size');
        delete el.dataset.roomy;

        const action = el.parentElement.querySelector('.IndexPage-toolbar-action');
        const wrapped = searching && action && action.offsetTop > el.offsetTop + el.offsetHeight / 2;
        if (wrapped && this.squeeze()) return this.placePanel();

        if (!this.fitLevel) {
            for (const roomy of ['cells', 'labels']) {
                el.dataset.roomy = roomy;
                if (!overflows()) return this.placePanel();
            }
            delete el.dataset.roomy;
        }

        const floor = this.fitLevel ? 10 : 11;
        for (let size = 11.5; size >= floor && overflows(); size -= 0.5) {
            el.style.setProperty('--cw-stat-size', size + 'px');
        }

        if (searching && overflows()) {
            const size = el.style.getPropertyValue('--cw-stat-size');
            el.style.removeProperty('--cw-stat-size');
            if (this.squeeze()) return this.placePanel();
            el.style.setProperty('--cw-stat-size', size);

            // No online cell to make a button of, or no room: hide the bar, but only
            // after the shorter steps below have failed too.
            if (this.fitLevel >= 2) {
                el.dataset.squeezed = 'hidden';
                // An open but invisible panel would still swallow the next click.
                if (this.expanded) {
                    this.expanded = false;
                    m.redraw();
                }
                return;
            }
        }

        // Still truncating at this step's smallest size: move to the next step and
        // fit again on the next redraw.
        if (overflows() && (this.fitLevel || 0) < 2) {
            this.fitLevel = (this.fitLevel || 0) + 1;
            m.redraw();
        }
        this.placePanel();
    }

    unsqueeze() {
        delete this.element.dataset.squeezed;
        if (this.element.parentElement) this.element.parentElement.style.removeProperty('--cw-search-max');
    }

    /**
     * Turn the bar into a button, keeping the toolbar on one row. If the row is
     * too full even for that, core's search button gives up the missing pixels
     * (it already ellipsizes a long query). Returns false, changing nothing, if
     * that would leave the query unreadable.
     */
    squeeze() {
        const el = this.element;
        const row = el.parentElement;
        const query = row.querySelector('.Search--active .Search-input');
        el.dataset.squeezed = 'button';

        const items = Array.from(row.children).filter((c) => c.offsetWidth);
        const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
        const needed = items.reduce((sum, c) => sum + c.getBoundingClientRect().width, gap * (items.length - 1));
        const missing = Math.ceil(needed - row.getBoundingClientRect().width);
        const queryWidth = query ? Math.floor(query.getBoundingClientRect().width) - missing : 0;

        if (el.querySelector('.CompactWidget-onlineWrapper') && (missing <= 0 || queryWidth >= QUERY_MIN_WIDTH)) {
            if (missing > 0) row.style.setProperty('--cw-search-max', queryWidth + 'px');
            return true;
        }

        this.unsqueeze();
        return false;
    }

    /**
     * Phone toolbar: the details panel is as wide as the bar, which can be too
     * narrow for the names in it. Below PANEL_MIN_WIDTH it gets that width
     * instead, shifted as needed to stay within the toolbar row. Opened from the
     * squeezed button, it spans the row.
     */
    placePanel() {
        const panel = this.element.querySelector('.CompactWidget-expanded');
        if (!panel || this.attrs.position !== 'inside-toolbar') return;

        const bar = this.element.getBoundingClientRect();
        const row = this.element.parentElement.getBoundingClientRect();
        const width = this.element.dataset.squeezed ? row.width : Math.min(PANEL_MIN_WIDTH, row.width);
        const widen = bar.width < width;
        panel.classList.toggle('CompactWidget-expanded--widened', widen);
        panel.style.width = widen ? width + 'px' : '';
        panel.style.right = widen ? 'auto' : '';
        panel.style.left = widen ? Math.max(row.left, Math.min(bar.left, row.right - width)) - bar.left + 'px' : '';
    }

    /**
     * Light dismiss: a pointer click outside the open panel only closes it.
     * The click is swallowed so it doesn't also open whatever was under it
     * (a discussion link, a button) — the convention of native popovers and
     * flyouts, and on phones it avoids navigating away by accident.
     * Keyboard-generated clicks (detail === 0, e.g. Enter on a focused link)
     * are deliberate, so those close the panel and go through.
     */
    onDocumentClick(e) {
        if (!this.expanded) return;
        if (this.element && this.element.contains(e.target)) return;
        if (e.detail !== 0) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
        }
        this.expanded = false;
        m.redraw();
    }

    onDocumentKeydown(e) {
        if (!this.expanded || e.key !== 'Escape') return;
        this.expanded = false;
        m.redraw();
        // Return focus to the toggle button so SR + keyboard users land back
        // where they were before opening the panel.
        const toggle = this.element && this.element.querySelector('.CompactWidget-toggle');
        if (toggle) toggle.focus();
    }

    view() {
        const isFullWidth = this.attrs.layout === 'full-width';
        const viewport = this.attrs.viewport;
        const isMobile = viewport === 'mobile';
        const isDesktop = viewport === 'desktop';
        const isDesktopFullWidth = isFullWidth && isDesktop;

        const showToggle = app.forum.attribute('forumStatsShowToggle') !== false;
        const expandedPanelWidth = isDesktopFullWidth
            ? (app.forum.attribute('forumStatsExpandedPanelWidth') || 'online-cell')
            : 'full-bar';
        const isOnlineCellMode = expandedPanelWidth === 'online-cell';

        const canViewOnline = app.forum.attribute('canViewOnlineUsers');
        const users = canViewOnline ? (app.forum.onlineUsers() || []) : [];
        const totalOnline = canViewOnline ? (app.forum.attribute('totalOnlineUsers') || 0) : 0;
        const hiddenOnline = canViewOnline ? (app.forum.attribute('hiddenOnlineUsers') || 0) : 0;

        // Guest counter: opt-in. `forumStatsShowOnlineGuests` is server-gated by the
        // viewOnlineUsers permission, so it auto-vanishes for actors denied online
        // visibility. `displayedOnline` is what the bar shows — depending on the
        // include-in-total toggle, that's either members-only or members+guests.
        const showOnlineGuests = canViewOnline && !!app.forum.attribute('forumStatsShowOnlineGuests');
        const includeGuestsInTotal = showOnlineGuests && !!app.forum.attribute('forumStatsIncludeGuestsInTotal');
        const onlineGuestsCount = showOnlineGuests ? (app.forum.attribute('onlineGuestsCount') || 0) : 0;
        const displayedOnline = includeGuestsInTotal ? (totalOnline + onlineGuestsCount) : totalOnline;

        const discussionsCount = app.forum.attribute('forumStatsDiscussionsCount');
        const postsCount = app.forum.attribute('forumStatsPostsCount');
        const usersCount = app.forum.attribute('forumStatsUsersCount');

        let latestUser = null;
        try {
            latestUser = app.forum.latestRegisteredUser();
        } catch (e) {}

        const hasAnyStat = discussionsCount != null || postsCount != null || usersCount != null;
        const hasOnline = canViewOnline && displayedOnline > 0;
        const overflowCount = Math.max(0, totalOnline - users.length - hiddenOnline);
        const hasExpandableContent = canViewOnline || latestUser;
        // Details reachable only through the panel: the latest member, or guests
        // not summed into the bar's number while no member is online (W3).
        const panelHasContent = !!latestUser
            || (canViewOnline && (users.length > 0 || hiddenOnline > 0 || overflowCount > 0 || onlineGuestsCount > 0));
        // No online cell to click, yet the panel has something: the bar-end
        // chevron and a bar-level panel must stand in for it.
        const panelNeedsOwnTrigger = !hasOnline && panelHasContent;
        const hasAnything = hasOnline || hasAnyStat || panelNeedsOwnTrigger;

        if (!hasAnything) return m('div');

        // Toggle is placed inline (inside online cell wrapper) on:
        // - Mobile (always, when online users are shown)
        // - Desktop online-cell mode (toggle anchors the dropdown to the online cell)
        // Falls back to bar-end if no online users are shown.
        const inlineToggle = hasOnline && (isMobile || (isDesktopFullWidth && isOnlineCellMode));

        const isInToolbar = this.attrs.position === 'inside-toolbar';
        const isAboveFooter = this.attrs.position === 'above-footer';
        const isInWidget = this.attrs.position === 'widget';

        const classNames = [
            this.expanded ? 'CompactWidget--expanded' : '',
            isFullWidth ? 'CompactWidget--fullWidth' : '',
            isInToolbar ? 'CompactWidget--inToolbar' : '',
            isAboveFooter ? 'CompactWidget--aboveFooter' : '',
            isInWidget ? 'CompactWidget--inWidget' : '',
            isDesktop ? 'CompactWidget--desktop' : '',
            isMobile ? 'CompactWidget--mobile' : '',
            isDesktopFullWidth && !isOnlineCellMode ? 'CompactWidget--fullBar' : '',
            isDesktopFullWidth && isOnlineCellMode ? 'CompactWidget--onlineCell' : '',
        ].filter(Boolean).join(' ');

        const pre = 'ekumanov-forum-widgets.forum.stats.';

        // Visible bar values only; aria-labels and tooltips keep the full number.
        // In a Widgets Core tile (as narrow as 180px) five-digit counts go compact
        // up front, as Widgets Core's own stats widget shows them.
        const displayNumber = (n) => ((isMobile && this.fitLevel) || (isInWidget && n >= 10000) ? compactNumber(n) : formatNumber(n));

        // buildStat: creates a stat element with optional tooltip.
        // Tooltips are shown on classic-sidebar desktop and mobile; never in full-width desktop
        // (which has inline labels or tappable cells instead).
        // noTooltip: suppress the tooltip explicitly (e.g. online stat on mobile, where tapping
        // the cell expands the panel and a tooltip would flicker on touch).
        const buildStat = (icon, value, tooltipKey, labelKey, extraClass, noTooltip) => {
            const inlineLabel = app.translator.trans(labelKey, { count: value });
            const tooltipText = app.translator.trans(tooltipKey);
            const accessibleLabel = formatNumber(value) + ' ' + inlineLabel;
            const useTooltip = !noTooltip && !isDesktopFullWidth;
            const statEl = m('span.CompactWidget-stat' + (extraClass || ''), {
                'aria-label': accessibleLabel,
                role: 'text',
            }, [
                m('i.fa-solid.' + icon, { 'aria-hidden': 'true' }),
                m('span', displayNumber(value)),
                isFullWidth ? m('span.CompactWidget-statLabel', inlineLabel) : null,
            ]);
            return useTooltip ? m(Tooltip, { text: tooltipText }, statEl) : statEl;
        };

        // Toggle button (shared between inline and bar-end placements)
        const toggleButton = hasExpandableContent && (showToggle || panelNeedsOwnTrigger)
            ? m('button.CompactWidget-toggle.Button.Button--icon.Button--link', {
                onclick: (e) => { e.stopPropagation(); this.expanded = !this.expanded; m.redraw.sync(); },
                'aria-label': this.expanded
                    ? app.translator.trans('ekumanov-forum-widgets.forum.aria.collapse_details')
                    : app.translator.trans('ekumanov-forum-widgets.forum.aria.expand_details'),
                'aria-expanded': String(this.expanded),
                tabIndex: (!inlineToggle && isDesktopFullWidth) ? '-1' : '0',
            }, m('i.fas', { className: this.expanded ? 'fa-chevron-up' : 'fa-chevron-down', 'aria-hidden': 'true' }))
            : null;

        // Expanded panel content (positioning differs by mode — rendered in different places below)
        const expandedPanel = this.expanded
            ? m('.CompactWidget-expanded', {
                onclick: (e) => e.stopPropagation(),
                role: 'region',
                'aria-label': app.translator.trans('ekumanov-forum-widgets.forum.aria.details_panel'),
            }, [
                // The counts the squeezed button has no room for (CSS shows them only then).
                isMobile && isInToolbar && hasAnyStat
                    ? m('.CompactWidget-expandedCounts', [
                        [usersCount, 'fa-user', 'label_users'],
                        [discussionsCount, 'fa-comments', 'label_discussions'],
                        [postsCount, 'fa-comment', 'label_posts'],
                    ].filter(([count]) => count != null).map(([count, icon, label]) => m('span', [
                        m('i.fa-solid.' + icon, { 'aria-hidden': 'true' }),
                        ' ' + formatNumber(count) + ' ',
                        app.translator.trans(pre + label, { count }),
                    ])))
                    : null,
                canViewOnline && (users.length > 0 || hiddenOnline > 0 || overflowCount > 0 || onlineGuestsCount > 0)
                    ? m('.CompactWidget-expandedSection', [
                        // role/aria-level instead of <h3> avoids inheriting the global <h3>
                        // typography (large bold text); CSS for .CompactWidget-expandedLabel
                        // still drives the visual style.
                        m('.CompactWidget-expandedLabel', {
                            id: 'compact-widget-online',
                            role: 'heading',
                            'aria-level': '3',
                        }, [
                            m('.CompactWidget-greenDot', { 'aria-hidden': 'true' }),
                            ' ',
                            app.translator.trans('ekumanov-forum-widgets.forum.online_users.title'),
                            ' (' + displayedOnline + ')',
                        ]),
                        m('.CompactWidget-expandedUsersList', {
                            role: 'list',
                            'aria-labelledby': 'compact-widget-online',
                        }, [
                            users.map(user =>
                                m(Link, {
                                    href: app.route('user', { username: user.slug() }),
                                    className: 'CompactWidget-expandedUser',
                                    key: user.id(),
                                    role: 'listitem',
                                }, [
                                    m(Avatar, { user: user }),
                                    m('span.CompactWidget-expandedUsername', user.displayName()),
                                ])
                            ),
                            overflowCount > 0
                                ? m('.CompactWidget-expandedUser.CompactWidget-expandedUser--overflow', {
                                    role: 'listitem',
                                    'aria-label': app.translator.trans('ekumanov-forum-widgets.forum.aria.overflow_users', { count: overflowCount }),
                                }, [
                                    m('span.CompactWidget-overflowAvatar', { 'aria-hidden': 'true' }, '+' + formatNumber(overflowCount)),
                                    m('span.CompactWidget-expandedUsername.CompactWidget-expandedUsername--muted',
                                        app.translator.trans('ekumanov-forum-widgets.forum.online_users.overflow_more')
                                    ),
                                ])
                                : null,
                            hiddenOnline > 0
                                ? m('.CompactWidget-expandedUser.CompactWidget-expandedUser--hidden.CompactWidget-expandedUser--summary', {
                                    role: 'listitem',
                                    'aria-label': hiddenOnline + ' ' + app.translator.trans('ekumanov-forum-widgets.forum.online_users.hidden_users', { count: hiddenOnline }),
                                }, [
                                    m('span.CompactWidget-hiddenAvatar', { 'aria-hidden': 'true' }, formatNumber(hiddenOnline)),
                                    m('span.CompactWidget-expandedUsername.CompactWidget-expandedUsername--muted',
                                        app.translator.trans('ekumanov-forum-widgets.forum.online_users.hidden_users', { count: hiddenOnline })
                                    ),
                                ])
                                : null,
                            onlineGuestsCount > 0
                                ? m('.CompactWidget-expandedUser.CompactWidget-expandedUser--guest.CompactWidget-expandedUser--summary', {
                                    role: 'listitem',
                                    'aria-label': onlineGuestsCount + ' ' + app.translator.trans('ekumanov-forum-widgets.forum.online_users.guests', { count: onlineGuestsCount }),
                                }, [
                                    m('span.CompactWidget-guestAvatar', { 'aria-hidden': 'true' }, formatNumber(onlineGuestsCount)),
                                    m('span.CompactWidget-expandedUsername.CompactWidget-expandedUsername--muted',
                                        app.translator.trans('ekumanov-forum-widgets.forum.online_users.guests', { count: onlineGuestsCount })
                                    ),
                                ])
                                : null,
                        ]),
                    ])
                    : null,

                latestUser
                    ? m('.CompactWidget-expandedSection', [
                        m('.CompactWidget-expandedLabel', { id: 'compact-widget-latest' },
                            app.translator.trans('ekumanov-forum-widgets.forum.stats.latest_registration')
                        ),
                        m(Link, {
                            href: app.route('user', { username: latestUser.slug() }),
                            className: 'CompactWidget-expandedUser',
                            'aria-labelledby': 'compact-widget-latest',
                        }, [
                            m(Avatar, { user: latestUser }),
                            m('span.CompactWidget-expandedUsername', username(latestUser)),
                        ]),
                    ])
                    : null,
            ])
            : null;

        // Build stats in order: online (1), users (2), discussions (3), posts (4)
        const stats = [];

        // Merge online + users into a single "N/M" cell on mobile inside-toolbar mode,
        // where horizontal space is tight (Latest dropdown + Mark-all-read button share the row).
        // Shows online icon + "online/total", click opens the expanded panel.
        const mergeOnlineUsers = isMobile && isInToolbar && hasOnline && usersCount != null;

        // Online users — first. Whenever clicking the online cell should open the panel
        // (everywhere except desktop full-bar mode, where the whole bar is the click target),
        // we wrap the stat in an interactive `.CompactWidget-onlineWrapper` div.
        if (mergeOnlineUsers) {
            // Last fit step: the members total gives way so the online count stays readable.
            const accessibleLabel = extractText(app.translator.trans('ekumanov-forum-widgets.forum.stats.label_online_over_total', {
                online: displayedOnline,
                total: usersCount,
            }));
            const mergedStat = m('span.CompactWidget-stat.CompactWidget-stat--online.CompactWidget-stat--merged', {
                'aria-label': accessibleLabel,
                role: 'text',
            }, [
                m('i.fa-solid.fa-user', { 'aria-hidden': 'true' }),
                m('span', [
                    displayNumber(displayedOnline),
                    this.fitLevel >= 2 ? null : m('span.CompactWidget-mergedTotal', '/' + displayNumber(usersCount)),
                ]),
                // One of these shows in each roomy step (see fitStats): "4 online users"
                // beside a separate members cell, or "4/940 users".
                m('span.CompactWidget-statLabel.CompactWidget-statLabel--cells', app.translator.trans(pre + 'label_online', { count: displayedOnline })),
                m('span.CompactWidget-statLabel.CompactWidget-statLabel--merged', app.translator.trans(pre + 'label_users', { count: usersCount })),
            ]);
            // The chevron shows only in the roomy "cells" step — otherwise the "N/M"
            // number pair needs every pixel on this already-cramped mobile toolbar row.
            // Tapping the cell still opens the panel, so losing it has no functional impact.
            stats.push(m('.CompactWidget-onlineWrapper', {
                onclick: (e) => { e.stopPropagation(); this.expanded = !this.expanded; m.redraw.sync(); },
                onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.expanded = !this.expanded; m.redraw.sync(); } },
                role: 'button',
                tabIndex: '0',
                'aria-expanded': String(this.expanded),
            }, [
                mergedStat,
                toggleButton,
            ]));
        } else if (hasOnline) {
            // Online cell is clickable in classic sidebar, mobile, and desktop online-cell modes —
            // anywhere except desktop full-bar, which handles clicks on the entire bar.
            const onlineCellClickable = hasExpandableContent && !(isDesktopFullWidth && !isOnlineCellMode);
            // Skip the tooltip when the cell IS the primary click target in a layout without
            // inline labels or a hovered bar (mobile + desktop online-cell). Classic keeps the
            // tooltip because icons there have no visible label.
            const noOnlineTooltip = inlineToggle;
            const onlineStat = buildStat('fa-user', displayedOnline, pre + 'tooltip_online', pre + 'label_online', '.CompactWidget-stat--online', noOnlineTooltip);

            if (onlineCellClickable) {
                stats.push(m('.CompactWidget-onlineWrapper', {
                    onclick: (e) => { e.stopPropagation(); this.expanded = !this.expanded; m.redraw.sync(); },
                    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.expanded = !this.expanded; m.redraw.sync(); } },
                    role: 'button',
                    tabIndex: '0',
                    'aria-expanded': String(this.expanded),
                }, [
                    onlineStat,
                    // Chevron goes inside the wrapper only when `inlineToggle` (mobile or
                    // desktop online-cell). Classic keeps the chevron at bar-end.
                    inlineToggle ? toggleButton : null,
                    // Panel inside wrapper only in desktop online-cell mode
                    isDesktopFullWidth && isOnlineCellMode ? expandedPanel : null,
                ]));
            } else {
                stats.push(onlineStat);
            }
        }

        // Users count — second. When merged with online above, it is hidden except in
        // the roomy "cells" step.
        if (usersCount != null) {
            stats.push(buildStat('fa-user', usersCount, pre + 'tooltip_users', pre + 'label_users', mergeOnlineUsers ? '.CompactWidget-stat--cellsOnly' : ''));
        }
        // Discussions count — third
        if (discussionsCount != null) {
            stats.push(buildStat('fa-comments', discussionsCount, pre + 'tooltip_discussions', pre + 'label_discussions', ''));
        }
        // Posts count — fourth
        if (postsCount != null) {
            stats.push(buildStat('fa-comment', postsCount, pre + 'tooltip_posts', pre + 'label_posts', ''));
        }

        // Bar is clickable in full-bar desktop mode only
        const barClickable = isDesktopFullWidth && !isOnlineCellMode && hasExpandableContent;

        return m('section.CompactWidget', {
            className: classNames,
            'aria-label': app.translator.trans('ekumanov-forum-widgets.forum.stats.title'),
        }, [
            m('.CompactWidget-bar', {
                onclick: barClickable
                    ? (e) => { e.stopPropagation(); this.expanded = !this.expanded; m.redraw.sync(); }
                    : undefined,
                onkeydown: barClickable
                    ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.expanded = !this.expanded; m.redraw.sync(); } }
                    : undefined,
                role: barClickable ? 'button' : undefined,
                tabIndex: barClickable ? '0' : undefined,
                'aria-expanded': barClickable ? String(this.expanded) : undefined,
            }, [
                m('.CompactWidget-stats', stats),
                // End-of-bar toggle: full-bar desktop mode or sidebar/mobile when no online users
                !inlineToggle ? toggleButton : null,
            ]),

            // Expanded panel at bar level for full-bar desktop and mobile
            // (online-cell desktop renders panel inside the online wrapper above,
            // unless there is no online cell to hold it)
            !isOnlineCellMode || !hasOnline ? expandedPanel : null,
        ]);
    }
}

// === Optional FoF Widgets Core integration ===
// Nothing here runs unless fof/forum-widgets-core is installed AND enabled, and
// the admin picked "Widgets Core" as the widget layout. Widgets Core is never
// imported: we only talk to the `app.widgets` manager it puts on the app, so
// forums without it ship and run exactly the code path they always have.
const EXTENSION_ID = 'ekumanov-forum-widgets';
const WIDGET_KEY = 'forumStats';
const WIDGETS_CORE_ID = 'fof-forum-widgets-core';

function widgetsCoreAvailable() {
    return !!(app.widgets && typeof app.widgets.add === 'function'
        && typeof flarum !== 'undefined' && flarum.extensions && WIDGETS_CORE_ID in flarum.extensions);
}

// The stats bar as a Widgets Core widget, framed like the widgets around it
// (header + box; the flat variant, since the bar draws its own box). Widgets Core tiles share their row with other
// widgets and shrink to 200px on phones, so the widget always uses the compact
// sidebar look (a 2x2 grid of icons and numbers), which fits any tile width.
// One instance serves every screen size; CSS keeps it visible on phones.
class ForumStatsWidget extends Component {
    view() {
        return m('.FofWidgets-Widget.FofWidgets-Widget--flat.ForumStatsWidget', [
            m('.FofWidgets-Widget-title', [
                m('span.FofWidgets-Widget-title-icon', m('i.icon.fas.fa-chart-bar', { 'aria-hidden': 'true' })),
                m('span.FofWidgets-Widget-title-label', app.translator.trans('ekumanov-forum-widgets.forum.stats.title')),
            ]),
            m('.FofWidgets-Widget-content', [
                m(CompactForumWidget, { layout: 'classic', viewport: 'desktop', position: 'widget' }),
            ]),
        ]);
    }
}

app.initializers.add('ekumanov/forum-widgets', () => {
    Forum.prototype.onlineUsers = Model.hasMany('onlineUsers');
    Forum.prototype.totalOnlineUsers = Model.attribute('totalOnlineUsers');
    Forum.prototype.hiddenOnlineUsers = Model.attribute('hiddenOnlineUsers');
    Forum.prototype.canViewOnlineUsers = Model.attribute('canViewOnlineUsers');
    Forum.prototype.forumStatsEnableHeartbeat = Model.attribute('forumStatsEnableHeartbeat');
    Forum.prototype.forumStatsShowOnlineGuests = Model.attribute('forumStatsShowOnlineGuests');
    Forum.prototype.forumStatsIncludeGuestsInTotal = Model.attribute('forumStatsIncludeGuestsInTotal');
    Forum.prototype.onlineGuestsCount = Model.attribute('onlineGuestsCount');
    Forum.prototype.latestRegisteredUser = Model.hasOne('latestRegisteredUser');

    // Helper: read settings lazily (app.forum is not available at initializer time)
    const getSavedLayout = () => app.forum.attribute('forumStatsWidgetLayout') || 'full-width';
    // "Widgets Core" mode hands every placement over to Widgets Core. If that
    // extension is later disabled, fall back to the full-width bar rather than
    // making the stats vanish.
    const useWidgetsCore = () => getSavedLayout() === 'widgets-core' && widgetsCoreAvailable();
    const getLayout = () => {
        const layout = getSavedLayout();
        return layout === 'widgets-core' ? 'full-width' : layout;
    };
    const getDesktopPos = () => app.forum.attribute('forumStatsBarPositionDesktop') || 'inside-toolbar';
    const getMobilePos = () => app.forum.attribute('forumStatsBarPositionMobile') || 'inside-toolbar';
    // contentItems priorities: Flarum renders higher priority earlier. Toolbar is ~100 and the
    // discussion list is below that. -1000 drops the widget to the end of IndexPage content,
    // rendering it directly above the site footer.
    const contentPriority = (pos) => {
        if (pos === 'above-toolbar') return 101;
        if (pos === 'above-footer') return -1000;
        return 95; // below-toolbar
    };

    // Desktop: classic sidebar layout
    extend(IndexSidebar.prototype, 'items', function (items) {
        if (useWidgetsCore() || getLayout() !== 'classic') return;
        const routeName = app.current && app.current.get('routeName');
        if (routeName !== 'index') return;
        const position = app.forum.attribute('forumStatsWidgetPosition') || -10;
        items.add('compactForumWidget', m(CompactForumWidget, { layout: 'classic', viewport: 'desktop' }), position);
    });

    // Inside-toolbar placements (desktop full-width + mobile)
    extend(IndexPage.prototype, 'toolbarItems', function (items) {
        const routeName = app.current && app.current.get('routeName');
        if (routeName !== 'index') return;
        if (useWidgetsCore()) return;
        if (getLayout() !== 'classic' && getDesktopPos() === 'inside-toolbar') {
            items.add('compactForumWidget', m(CompactForumWidget, { layout: 'full-width', position: 'inside-toolbar', viewport: 'desktop' }), 95);
        }
        if (getMobilePos() === 'inside-toolbar') {
            items.add('compactForumWidgetMobile', m(CompactForumWidget, { layout: 'full-width', position: 'inside-toolbar', viewport: 'mobile' }), 95);
        }
    });

    // Desktop full-width above/below/footer + Mobile above/below/footer (not inside-toolbar).
    extend(IndexPage.prototype, 'contentItems', function (items) {
        const routeName = app.current && app.current.get('routeName');
        if (routeName !== 'index') return;
        if (useWidgetsCore()) return;

        if (getLayout() !== 'classic' && getDesktopPos() !== 'inside-toolbar') {
            items.add('compactForumWidget', m(CompactForumWidget, { layout: 'full-width', viewport: 'desktop', position: getDesktopPos() }), contentPriority(getDesktopPos()));
        }
        if (getMobilePos() !== 'inside-toolbar') {
            items.add('compactForumWidgetMobile', m(CompactForumWidget, { layout: 'full-width', viewport: 'mobile', position: getMobilePos() }), contentPriority(getMobilePos()));
        }
    });

    // Register with Widgets Core only when it is there. Registering is not
    // showing: until the admin picks the "Widgets Core" layout, isDisabled keeps
    // the tile out of every Widgets Core section, so updating this extension on
    // a forum that already runs Widgets Core changes nothing on its own.
    // Shown on the discussion list only, like the native placements, whose
    // data refresh and heartbeat are tied to that route.
    if (widgetsCoreAvailable()) {
        app.widgets.add({
            key: WIDGET_KEY,
            component: ForumStatsWidget,
            placement: 'top',
            position: 0,
            isUnique: true,
            icon: 'fas fa-chart-bar',
            isDisabled: () => {
                if (!app.forum || !useWidgetsCore()) return true;
                const routeName = app.current && app.current.get('routeName');
                if (routeName !== 'index') return true;
                return !hasVisibleWidgetData();
            },
        }, EXTENSION_ID);
    }

    // Refresh widget data when returning to the index via SPA navigation.
    // `app.previous?.type` is falsy on the very first page load (initial bootstrap
    // already hydrated the forum resource), so this only fires on re-entry.
    extend(IndexPage.prototype, 'oninit', function () {
        if (app.previous?.type) refreshForumData();
    });

    // Start the presence heartbeat. `fireHeartbeat()` does the per-tick gating
    // (session, visibility, setting); `scheduleNextHeartbeat()` owns the cadence,
    // jitter, and failure backoff. `app.forum`/`app.session` aren't reliably
    // populated at initializer top-level, so attribute reads happen inside the tick.
    document.addEventListener('visibilitychange', () => {
        // Returning to a foreground tab: ping now (and reset the schedule) so
        // presence updates promptly instead of waiting out the timer.
        if (document.visibilityState === 'visible') triggerHeartbeatNow();
    });

    // Authenticated users have last_seen_at refreshed when the page itself was
    // served, so they're already counted on first paint and the first tick can
    // wait one interval. Guests don't get that free hit — ping once right away
    // (deferred a tick so app.forum is populated) so they show up immediately
    // rather than after the first interval.
    if (!app.session || !app.session.user) {
        setTimeout(triggerHeartbeatNow, 0);
    } else {
        scheduleNextHeartbeat();
    }
});
