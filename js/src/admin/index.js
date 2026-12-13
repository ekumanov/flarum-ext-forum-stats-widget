import app from 'flarum/admin/app';
import { extend } from 'flarum/common/extend';
import ExtensionPage from 'flarum/admin/components/ExtensionPage';

// Optional FoF Widgets Core integration. `flarum.extensions` holds enabled
// extensions only, and `app.widgets` is the manager Widgets Core installs.
const WIDGETS_CORE_ID = 'fof-forum-widgets-core';
const widgetsCoreAvailable = () => !!(app.widgets && typeof app.widgets.add === 'function'
    && typeof flarum !== 'undefined' && flarum.extensions && WIDGETS_CORE_ID in flarum.extensions);

app.initializers.add('ekumanov/forum-widgets', () => {
    const reg = app.registry.for('ekumanov-forum-widgets');
    const savedLayout = app.data.settings['ekumanov-forum-widgets.widget_layout'] || 'full-width';

    const layoutOptions = {
        'classic': app.translator.trans('ekumanov-forum-widgets.admin.settings.widget_layout_classic'),
        'full-width': app.translator.trans('ekumanov-forum-widgets.admin.settings.widget_layout_full_width'),
    };
    // Offer the Widgets Core layout only where it can work. A forum that saved
    // it and then disabled Widgets Core still sees the option, so the select
    // shows the saved value; the forum falls back to the full-width bar.
    if (widgetsCoreAvailable() || savedLayout === 'widgets-core') {
        layoutOptions['widgets-core'] = app.translator.trans('ekumanov-forum-widgets.admin.settings.widget_layout_widgets_core');
    }

    // Put the stats bar in the Widgets Core layout editor only once the admin
    // chose that layout, so the editor never offers a tile that would not show.
    // Changing the layout takes effect in the editor after a page reload.
    if (widgetsCoreAvailable() && savedLayout === 'widgets-core') {
        app.widgets.add({
            key: 'forumStats',
            component: null,
            placement: 'top',
            position: 0,
            isUnique: true,
            isDisabled: false,
            icon: 'fas fa-chart-bar',
            title: () => app.translator.trans('ekumanov-forum-widgets.admin.settings.widgets_core_tile_title'),
        }, 'ekumanov-forum-widgets');
    }

    // === Section: Widget Display ===
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.widget_layout',
        type: 'select',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.widget_layout'),
        help: widgetsCoreAvailable() || savedLayout === 'widgets-core'
            ? app.translator.trans('ekumanov-forum-widgets.admin.settings.widget_layout_help_widgets_core')
            : app.translator.trans('ekumanov-forum-widgets.admin.settings.widget_layout_help'),
        options: layoutOptions,
        default: 'full-width',
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.bar_position_desktop',
        type: 'select',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_desktop'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_desktop_help'),
        options: {
            'above-toolbar': app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_above'),
            'inside-toolbar': app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_inside'),
            'below-toolbar': app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_below'),
            'above-footer': app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_above_footer'),
        },
        default: 'inside-toolbar',
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.bar_position_mobile',
        type: 'select',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_mobile'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_mobile_help'),
        options: {
            'above-toolbar': app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_above'),
            'inside-toolbar': app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_inside'),
            'below-toolbar': app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_below'),
            'above-footer': app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_above_footer'),
        },
        default: 'inside-toolbar',
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.widget_position',
        type: 'number',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.widget_position'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.widget_position_help'),
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.show_toggle',
        type: 'boolean',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.show_toggle'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.show_toggle_help'),
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.expanded_panel_width',
        type: 'select',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.expanded_panel_width'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.expanded_panel_width_help'),
        options: {
            'full-bar': app.translator.trans('ekumanov-forum-widgets.admin.settings.expanded_panel_width_full_bar'),
            'online-cell': app.translator.trans('ekumanov-forum-widgets.admin.settings.expanded_panel_width_online_cell'),
        },
        default: 'online-cell',
    });

    // === Section: Online Users ===
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.show_online_users',
        type: 'boolean',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.show_online_users'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.show_online_users_help'),
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.last_seen_interval',
        type: 'number',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.last_seen_interval'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.last_seen_interval_help'),
        min: 1,
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.online_users_cache_ttl',
        type: 'number',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.online_users_cache_ttl'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.online_users_cache_ttl_help'),
        min: 0,
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.enable_heartbeat',
        type: 'boolean',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.enable_heartbeat'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.enable_heartbeat_help'),
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.show_online_guests',
        type: 'boolean',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.show_online_guests'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.show_online_guests_help'),
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.include_guests_in_total',
        type: 'boolean',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.include_guests_in_total'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.include_guests_in_total_help'),
    });

    // === Section: Forum Statistics ===
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.show_discussions_count',
        type: 'boolean',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.show_discussions_count'),
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.show_posts_count',
        type: 'boolean',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.show_posts_count'),
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.show_users_count',
        type: 'boolean',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.show_users_count'),
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.show_latest_registration',
        type: 'boolean',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.show_latest_registration'),
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.stats_cache_duration',
        type: 'number',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.stats_cache_duration'),
        help: app.translator.trans('ekumanov-forum-widgets.admin.settings.stats_cache_duration_help'),
        min: 0,
    });
    reg.registerSetting({
        setting: 'ekumanov-forum-widgets.ignore_private_discussions',
        type: 'boolean',
        label: app.translator.trans('ekumanov-forum-widgets.admin.settings.ignore_private_discussions'),
    });

    // === Permissions ===
    reg.registerPermission({
        icon: 'fas fa-users',
        label: app.translator.trans('ekumanov-forum-widgets.admin.permissions.view_online_users'),
        permission: 'ekumanov-forum-widgets.viewOnlineUsers',
        allowGuest: true,
    }, 'view');

    reg.registerPermission({
        icon: 'fas fa-chart-bar',
        label: app.translator.trans('ekumanov-forum-widgets.admin.permissions.view_discussions_count'),
        permission: 'ekumanov-forum-widgets.viewStats.discussionsCount',
        allowGuest: true,
    }, 'view');
    reg.registerPermission({
        icon: 'fas fa-chart-bar',
        label: app.translator.trans('ekumanov-forum-widgets.admin.permissions.view_posts_count'),
        permission: 'ekumanov-forum-widgets.viewStats.postsCount',
        allowGuest: true,
    }, 'view');
    reg.registerPermission({
        icon: 'fas fa-chart-bar',
        label: app.translator.trans('ekumanov-forum-widgets.admin.permissions.view_users_count'),
        permission: 'ekumanov-forum-widgets.viewStats.usersCount',
        allowGuest: true,
    }, 'view');
    reg.registerPermission({
        icon: 'fas fa-chart-bar',
        label: app.translator.trans('ekumanov-forum-widgets.admin.permissions.view_latest_registration'),
        permission: 'ekumanov-forum-widgets.viewStats.latestMember',
        allowGuest: true,
    }, 'view');

    // Toggle-based conditional disabling of dependent settings
    const applyDependencies = (container) => {
        if (!container) return;

        const groups = container.querySelectorAll('.Form-group');
        const settingValues = {};

        // Bind a 'change' handler exactly once per control. applyDependencies
        // re-runs on every ExtensionPage update, so binding must be idempotent —
        // the previous remove/add pair passed a fresh arrow each call, so
        // removeEventListener matched nothing and listeners accumulated.
        const bindOnce = (el) => {
            if (!el || el.dataset.ekDepsBound) return;
            el.addEventListener('change', () => applyDependencies(container));
            el.dataset.ekDepsBound = '1';
        };

        // Collect current values of toggle/select settings
        groups.forEach(group => {
            const checkbox = group.querySelector('input[type="checkbox"]');
            const select = group.querySelector('select');
            const labelEl = group.querySelector('label');
            if (!labelEl) return;
            const labelText = labelEl.textContent || '';

            if (checkbox && labelText.indexOf(app.translator.trans('ekumanov-forum-widgets.admin.settings.show_online_users').toString()) > -1) {
                settingValues.showOnlineUsers = checkbox.checked;
                bindOnce(checkbox);
            }
            if (checkbox && labelText.indexOf(app.translator.trans('ekumanov-forum-widgets.admin.settings.show_online_guests').toString()) > -1) {
                settingValues.showOnlineGuests = checkbox.checked;
                bindOnce(checkbox);
            }
            if (select && labelText.indexOf(app.translator.trans('ekumanov-forum-widgets.admin.settings.widget_layout').toString()) > -1) {
                settingValues.widgetLayout = select.value;
                bindOnce(select);
            }
        });

        // Labels for settings dependent on "Show online users"
        const onlineSettingLabels = [
            app.translator.trans('ekumanov-forum-widgets.admin.settings.last_seen_interval').toString(),
            app.translator.trans('ekumanov-forum-widgets.admin.settings.online_users_cache_ttl').toString(),
            app.translator.trans('ekumanov-forum-widgets.admin.settings.enable_heartbeat').toString(),
            app.translator.trans('ekumanov-forum-widgets.admin.settings.show_online_guests').toString(),
        ];

        // "Include guests in total" depends on BOTH show_online_users AND show_online_guests.
        // Disabled when either is off.
        const includeGuestsLabel = app.translator.trans('ekumanov-forum-widgets.admin.settings.include_guests_in_total').toString();

        // Labels for layout-dependent settings
        const widgetPositionLabel = app.translator.trans('ekumanov-forum-widgets.admin.settings.widget_position').toString();
        const barPositionDesktopLabel = app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_desktop').toString();
        const barPositionMobileLabel = app.translator.trans('ekumanov-forum-widgets.admin.settings.bar_position_mobile').toString();

        // Apply disabled states
        groups.forEach(group => {
            const labelEl = group.querySelector('label');
            if (!labelEl) return;
            const labelText = labelEl.textContent || '';

            // Online user sub-settings
            if (onlineSettingLabels.some(sl => labelText.indexOf(sl) > -1)) {
                group.classList.toggle('ekumanov-forum-widgets-disabled', settingValues.showOnlineUsers === false);
            }

            // Include-guests-in-total: disabled if EITHER online users OR online guests is off
            if (labelText.indexOf(includeGuestsLabel) > -1) {
                const disabled = settingValues.showOnlineUsers === false || settingValues.showOnlineGuests === false;
                group.classList.toggle('ekumanov-forum-widgets-disabled', disabled);
            }

            // Widget position depends on classic layout
            if (labelText.indexOf(widgetPositionLabel) > -1) {
                group.classList.toggle('ekumanov-forum-widgets-disabled', settingValues.widgetLayout !== 'classic');
            }

            // Bar position (desktop) depends on full-width layout
            if (labelText.indexOf(barPositionDesktopLabel) > -1) {
                group.classList.toggle('ekumanov-forum-widgets-disabled', settingValues.widgetLayout !== 'full-width');
            }

            // In the Widgets Core layout, Widgets Core places the bar on every screen size
            if (labelText.indexOf(barPositionMobileLabel) > -1) {
                group.classList.toggle('ekumanov-forum-widgets-disabled', settingValues.widgetLayout === 'widgets-core');
            }

            // Expanded panel width depends on full-width layout
            const expandedPanelWidthLabel = app.translator.trans('ekumanov-forum-widgets.admin.settings.expanded_panel_width').toString();
            if (labelText.indexOf(expandedPanelWidthLabel) > -1) {
                group.classList.toggle('ekumanov-forum-widgets-disabled', settingValues.widgetLayout !== 'full-width' && settingValues.widgetLayout !== 'widgets-core');
            }
        });
    };

    extend(ExtensionPage.prototype, 'oncreate', function () {
        if (this.extension && this.extension.id !== 'ekumanov-forum-widgets') return;
        // Bind event listeners for dependency toggles
        const boundApply = () => applyDependencies(this.element);
        setTimeout(boundApply, 100);
        this._ekumanovApplyDeps = boundApply;
    });

    extend(ExtensionPage.prototype, 'onupdate', function () {
        if (this.extension && this.extension.id !== 'ekumanov-forum-widgets') return;
        setTimeout(() => applyDependencies(this.element), 50);
    });
});
