// Tray tab — a Control Center for the notch.
//
//   ┌ Connectivity ─────────────┐ ┌ Silence ┐ ┌ Night  ┐
//   │ ◉ Wi-Fi      ADITYA     › │ │         │ │ Light  │
//   │ ◉ Bluetooth  2 on       › │ ├─────────┤ ├────────┤
//   │ ◉ Hotspot    Off          │ │ Screen- │ │ Lock   │
//   │ ◉ Airplane   Off          │ │ shot    │ │        │
//   └───────────────────────────┘ └─────────┘ └────────┘
//   [🔊 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ] 45%
//   [☀ ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ ] 70%
//   ┌ Devices ──────────────────┐ ┌ System ───────────────┐
//   └───────────────────────────┘ └───────────────────────┘
//   Top bar  ⓘ ⓘ ⓘ ⓘ
//
// Everything updates in place: toggles restyle, sliders follow the mixer and
// backlight, meters scale a fill (a transform — no relayout) and only the
// device list is rebuilt when BlueZ / UPower report a change.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Slider from 'resource:///org/gnome/shell/ui/slider.js';

import { TRAY_TILES, TRAY_SHORTCUTS, agentOfSection } from '../helpers/config.js';
import { addPressFeedback } from '../helpers/motion.js';
import { accentHex, accentRgbStr } from '../helpers/widgets.js';

const SCREENCAST = 1;   // UIMode.SCREENCAST in the shell's screenshot.js
const DEV_CAP = 3;
const HOT = 85;   // meter turns amber past this

function label(text, cls, props = {}) {
    let l = new St.Label({ text, style_class: cls, y_align: Clutter.ActorAlign.CENTER, ...props });
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return l;
}

function onStyle() {
    return `background-color: ${accentHex()}; color: #0b0b0e;`;
}

const TrayFeatures = {
    _renderSystemTab() {
        if (this._trayEdit) {
            this._renderTrayEdit();
            return;
        }
        let panel = new St.BoxLayout({ style_class: 'notchnux-panel nn-cc', orientation: Clutter.Orientation.VERTICAL, x_expand: true });
        // Only what is shown has an entry here; every refresh checks for it.
        let ui = { conn: null, tiles: {}, shortcuts: {}, sliders: {}, devList: null };
        this._trayUi = ui;

        for (let offer of this._buildAgentOffers())
            panel.add_child(offer);

        // Sections in the user's order. Two half-width ones in a row share a line.
        const HALF = ['conn', 'tiles', 'devices', 'system'];
        let ids = this._traySections().filter(id => id !== 'tiles' || this._config.trayTiles.length > 0);
        for (let i = 0; i < ids.length; i++) {
            let paired = HALF.includes(ids[i]) && HALF.includes(ids[i + 1]);
            let actor = this._traySection(ids[i], ui, paired ? ids[i + 1] : null);
            if (paired) {
                let line = new St.BoxLayout({ style_class: 'nn-cc-line', x_expand: true });
                line.add_child(actor);
                line.add_child(this._traySection(ids[i + 1], ui, ids[i]));
                i++;
                actor = line;
            }
            if (actor)
                panel.add_child(actor);
        }

        let edit = new St.Button({ style_class: 'nn-cc-edit', can_focus: true, accessible_name: 'Edit Tray',
            x_align: Clutter.ActorAlign.CENTER });
        edit.set_child(new St.Icon({ icon_name: 'document-edit-symbolic', icon_size: 13 }));
        edit.connect('clicked', () => this._setTrayEdit(true));
        addPressFeedback(edit);
        panel.add_child(edit);

        this._mount(panel);
        this._fillTrayDevices();
        this._syncTrayToggles();
        this._syncTraySliders();
        this._updateSystemTabMeters(false);
    },

    // `partner` is the section sharing the line, if any.
    _traySection(id, ui, partner) {
        let agent = agentOfSection(id);
        if (agent)
            return this._buildAgentCard(agent);
        switch (id) {
        case 'conn': return this._trayConnections(ui, partner);
        case 'tiles': return this._trayTileGrid(ui, !!partner);
        case 'volume': {
            let row = ui.sliders.volume = this._ccSlider(this._system.volume / 100, v => {
                if (this._system.isMuted && v > 0)
                    this._system.setMuted(false);
                this._system.setVolume(v);
            }, () => {
                this._system.setMuted(!this._system.isMuted);
                this._syncTraySliders();
            });
            row.btn.accessible_name = 'Mute';
            return row.row;
        }
        case 'brightness': {
            let row = ui.sliders.bright = this._ccSlider((this._system.getBrightness() ?? 0) / 100,
                v => this._system.setBrightness(Math.max(1, v)));
            row.icon.icon_name = 'display-brightness-symbolic';
            row.btn.reactive = false;
            return row.row;
        }
        case 'devices': {
            let card = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list nn-cc-devcard', orientation: Clutter.Orientation.VERTICAL, x_expand: true });
            card.add_child(label('DEVICES', 'nook-card-eyebrow'));
            ui.devList = new St.BoxLayout({ style_class: 'nn-cc-devlist', orientation: Clutter.Orientation.VERTICAL, x_expand: true });
            card.add_child(ui.devList);
            return card;
        }
        case 'system': return this._traySystemCard();
        // Null when there is nothing to mirror.
        case 'topbar': return this._buildTrayMirror();
        }
        return null;
    },

    _trayConnections(ui, partner) {
        let conn = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-conn', orientation: Clutter.Orientation.VERTICAL, x_expand: true });
        ui.conn = {};
        ui.conn.wifi = this._ccRow(conn, 'Wi-Fi', () => {
            let on = !this._system.getWifiInfo().enabled;
            this._system.setWifiEnabled(on);
            ui.conn.wifi.update(on, on ? 'Turning on…' : 'Off');
            this._scheduleTrayReRender();
        }, () => this._openWifiScanOverlay());
        ui.conn.bt = this._ccRow(conn, 'Bluetooth', () => {
            let on = !this._system.getBluetoothPowered();
            ui.conn.bt.update(on, on ? 'Turning on…' : 'Off');
            this._system.setBluetoothRadio(on, () => this._queueTrayCardsRefresh());
        }, () => this._openBluetoothScanOverlay());
        let ids = this._config.trayShortcuts.filter(id => this._shortcutAvailable(id));
        if (ids.length > 0)
            conn.add_child(this._trayShortcutRow(ui, ids, partner));
        return conn;
    },

    // The app a shortcut opens, or null when it isn't one or isn't installed.
    _shortcutApp(id) {
        for (let app of TRAY_SHORTCUTS.find(s => s.id === id)?.apps ?? []) {
            if (app === 'browser')
                app = Gio.AppInfo.get_default_for_type('x-scheme-handler/https', false)?.get_id();
            let found = app && Shell.AppSystem.get_default().lookup_app(app);
            if (found)
                return found;
        }
        return null;
    },

    _shortcutAvailable(id) {
        return id === 'hotspot' || id === 'air' || !!this._shortcutApp(id);
    },

    // The icons spread over the card's width, so a row has no empty end.
    _trayShortcutRow(ui, ids, partner) {
        const ICON = 34, MIN_GAP = 10, MAX_GAP = 44;
        let line = this._dashWidth() - 44;   // the dashboard's side padding
        let card = partner === 'tiles' ? line - 10 - this._tileGridWidth()
            : partner ? Math.floor((line - 10) / 2) - 20 : line;
        let room = card - 20;                // the card's own padding
        let perRow = Math.floor((room + MIN_GAP) / (ICON + MIN_GAP));
        let across = Math.min(perRow, ids.length);
        let gap = across > 1 ? Math.min(MAX_GAP, Math.floor((room - across * ICON) / (across - 1))) : 0;
        let single = ids.length <= perRow;
        let box = new St.BoxLayout({ style_class: 'nn-cc-shortcuts', orientation: Clutter.Orientation.VERTICAL,
            x_expand: true, y_expand: true });
        let row = null;
        ids.forEach((id, i) => {
            if (i % perRow === 0) {
                row = new St.BoxLayout({ style: `spacing: ${gap}px;`, x_expand: true,
                    y_expand: single, y_align: single ? Clutter.ActorAlign.CENTER : Clutter.ActorAlign.START });
                box.add_child(row);
            }
            let def = TRAY_SHORTCUTS.find(s => s.id === id);
            let btn = new St.Button({ style_class: 'nn-cc-circle', can_focus: true, accessible_name: def.label });
            btn.set_child(new St.Icon({ icon_name: def.icon, icon_size: 16 }));
            btn.connect('clicked', () => this._onShortcut(id));
            addPressFeedback(btn, 0.88);
            this._attachTrayTooltip(btn, def.label);
            row.add_child(btn);
            ui.shortcuts[id] = btn;
        });
        return box;
    },

    _onShortcut(id) {
        if (id === 'hotspot') {
            this._toggleHotspot();
        } else if (id === 'air') {
            let on = !this._system.getAirplaneMode();
            this._markShortcut('air', on);
            this._system.setAirplaneMode(on, () => this._queueTrayCardsRefresh());
        } else {
            this._collapseImmediately();
            this._shortcutApp(id)?.activate();
        }
    },

    _markShortcut(id, on, enabled = true) {
        let btn = this._trayUi?.shortcuts?.[id];
        if (!btn) return;
        btn.set_style(on ? onStyle() : null);
        btn.reactive = enabled;
        btn.opacity = enabled ? 255 : 110;
    },

    // Width of the buttons when they share a line.
    _tileGridWidth() {
        return this._config.trayTiles.length <= 4 ? 232 : 332;
    },

    _trayTileGrid(ui, paired) {
        let ids = this._config.trayTiles;
        let cols = paired ? (ids.length <= 4 ? 2 : 3) : Math.min(5, ids.length);
        let grid = new St.BoxLayout({ style_class: 'nn-cc-grid', orientation: Clutter.Orientation.VERTICAL, x_expand: !paired });
        if (paired)
            grid.width = this._tileGridWidth();
        let row = null;
        ids.forEach((id, i) => {
            if (i % cols === 0) {
                row = new St.BoxLayout({ style_class: 'nn-cc-grid-row', x_expand: true, y_expand: true });
                row.layout_manager.homogeneous = true;
                grid.add_child(row);
            }
            let def = TRAY_TILES.find(t => t.id === id);
            ui.tiles[id] = this._ccTile(row, def.label, this._trayTileAction(id));
        });
        return grid;
    },

    // What pressing a button does, or null when this computer can't do it.
    _trayTileAction(id) {
        let away = fn => () => {
            this._collapseImmediately();
            fn();
        };
        let toggle = fn => () => {
            fn();
            this._syncTrayToggles();
        };
        switch (id) {
        case 'night': return this._night.available ? toggle(() => this._night.toggle()) : null;
        case 'dark': return toggle(() => this._toggleDarkStyle());
        case 'dnd': return toggle(() => {
            let dnd = this._notificationSettings();
            dnd.set_boolean('show-banners', !dnd.get_boolean('show-banners'));
        });
        case 'awake': return toggle(() => this._setKeepAwake(!this._keepAwakeOn));
        case 'focus': return toggle(() => {
            if (this._prod.focusActive) this._prod.resetFocus();
            else this._prod.startFocus();
        });
        case 'shot': return away(() => Main.screenshotUI.open());
        case 'record': return away(() => Main.screenshotUI.open(SCREENCAST));
        case 'lock': return away(() => Main.screenShield.lock(true));
        case 'settings': return away(() => Shell.AppSystem.get_default().lookup_app('org.gnome.Settings.desktop')?.activate());
        }
        return null;
    },

    // Whether a button is on, and the line under its name.
    _trayTileState(id) {
        let onOff = (on, icon) => [on, on ? 'On' : 'Off', icon];
        switch (id) {
        case 'night': return this._night.available ? [this._night.on, this._night.text] : [false, 'Unavailable'];
        case 'dark': return onOff(this._interfaceSettings().get_string('color-scheme') === 'prefer-dark');
        case 'dnd': {
            let silent = !this._notificationSettings().get_boolean('show-banners');
            return onOff(silent, silent ? 'notifications-disabled-symbolic' : 'preferences-system-notifications-symbolic');
        }
        case 'awake': return onOff(this._keepAwakeOn);
        case 'focus': return this._prod.focusActive ? [true, 'Stop'] : [false, 'Start'];
        case 'shot': return [false, 'Capture'];
        case 'record': return [false, 'Screen'];
        case 'lock': return [false, 'Screen'];
        default: return [false, 'Open'];
        }
    },

    _traySystemCard() {
        let sysCard = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list', orientation: Clutter.Orientation.VERTICAL, x_expand: true });
        sysCard.add_child(label('SYSTEM', 'nook-card-eyebrow'));
        this._trayMeters = {
            cpu: this._ccMeter(sysCard, 'CPU'),
            ram: this._ccMeter(sysCard, 'Memory'),
            disk: this._ccMeter(sysCard, 'Disk'),
        };
        let net = new St.BoxLayout({ style_class: 'nn-cc-meter nn-cc-net', x_expand: true });
        net.add_child(label('Network', 'nn-cc-meter-name'));
        let down = label('', 'nn-cc-net-rate', { x_expand: true, x_align: Clutter.ActorAlign.END });
        let up = label('', 'nn-cc-net-rate');
        net.add_child(new St.Icon({ icon_name: 'go-down-symbolic', icon_size: 11, style_class: 'nn-cc-net-icon', y_align: Clutter.ActorAlign.CENTER }));
        net.add_child(down);
        net.add_child(new St.Icon({ icon_name: 'go-up-symbolic', icon_size: 11, style_class: 'nn-cc-net-icon', y_align: Clutter.ActorAlign.CENTER }));
        net.add_child(up);
        sysCard.add_child(net);
        this._trayMeters.net = { down, up };
        return sysCard;
    },

    // One connectivity row: a round toggle, then a name + state that opens a
    // detail sheet (when `onOpen` is given) or toggles too.
    _ccRow(parent, name, onToggle, onOpen = null) {
        let row = new St.BoxLayout({ style_class: 'nn-cc-row', x_expand: true });
        let circle = new St.Button({ style_class: 'nn-cc-circle', can_focus: true, accessible_name: name,
            y_align: Clutter.ActorAlign.CENTER });
        let icon = new St.Icon({ icon_size: 16 });
        circle.set_child(icon);
        circle.connect('clicked', onToggle);
        addPressFeedback(circle, 0.88);
        row.add_child(circle);

        let textBtn = new St.Button({ style_class: 'nn-cc-rowbtn', x_expand: true, can_focus: !!onOpen });
        let box = new St.BoxLayout({ x_expand: true });
        let texts = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        texts.add_child(label(name, 'nn-cc-name'));
        let sub = label('', 'nn-cc-sub');
        texts.add_child(sub);
        box.add_child(texts);
        if (onOpen)
            box.add_child(new St.Icon({ icon_name: 'go-next-symbolic', icon_size: 12,
                style_class: 'nn-cc-chevron', y_align: Clutter.ActorAlign.CENTER }));
        textBtn.set_child(box);
        textBtn.connect('clicked', onOpen ?? onToggle);
        row.add_child(textBtn);
        parent.add_child(row);

        let item = {
            row, circle, icon,
            update: (on, subText, iconName = null) => {
                if (iconName) icon.icon_name = iconName;
                circle.set_style(on ? onStyle() : null);
                if (on) circle.add_style_class_name('nn-cc-circle-on');
                else circle.remove_style_class_name('nn-cc-circle-on');
                sub.set_text(subText);
            },
            setEnabled: enabled => {
                circle.reactive = enabled;
                row.opacity = enabled ? 255 : 110;
            },
        };
        return item;
    },

    // A square quick tile: icon in a circle, name, state.
    _ccTile(parent, name, onClick) {
        let btn = new St.Button({ style_class: 'nn-cc-card nn-cc-tile', x_expand: true, y_expand: true,
            can_focus: true, accessible_name: name, reactive: !!onClick });
        let col = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true });
        let circle = new St.Bin({ style_class: 'nn-cc-circle nn-cc-circle-sm', x_align: Clutter.ActorAlign.START });
        let icon = new St.Icon({ icon_size: 15 });
        circle.set_child(icon);
        col.add_child(circle);
        col.add_child(new St.Widget({ y_expand: true }));
        col.add_child(label(name, 'nn-cc-name'));
        let sub = label('', 'nn-cc-sub');
        col.add_child(sub);
        btn.set_child(col);
        if (onClick) {
            btn.connect('clicked', onClick);
            addPressFeedback(btn, 0.95);
        } else {
            btn.opacity = 110;
        }
        parent.add_child(btn);
        return {
            btn,
            update: (on, subText, iconName = null) => {
                if (iconName) icon.icon_name = iconName;
                circle.set_style(on ? onStyle() : null);
                if (on) btn.add_style_class_name('nn-cc-tile-on');
                else btn.remove_style_class_name('nn-cc-tile-on');
                sub.set_text(subText);
            },
        };
    },

    // A Control Center pill slider: GNOME's own Slider (drag, scroll and
    // keyboard for free) themed thick, with its icon inside on the left.
    _ccSlider(value, onChange, onIcon = null) {
        let row = new St.BoxLayout({ style_class: 'nn-cc-slider-row', x_expand: true });
        // Fixed layout: the slider is bound to the stack's size and the icon
        // button sits at a fixed inset (BinLayout ignores child alignment here).
        let stack = new St.Widget({ layout_manager: new Clutter.FixedLayout(), x_expand: true, height: 34 });
        let slider = new Slider.Slider(Math.max(0, Math.min(1, value)));
        slider.add_style_class_name('nn-cc-slider');
        slider.set_style(`-barlevel-active-background-color: ${accentHex()};`);
        slider.add_constraint(new Clutter.BindConstraint({ source: stack, coordinate: Clutter.BindCoordinate.SIZE }));
        stack.add_child(slider);
        let btn = new St.Button({ style_class: 'nn-cc-slider-btn', x: 5, y: 4, can_focus: !!onIcon });
        let icon = new St.Icon({ icon_size: 15, style_class: 'nn-cc-slider-icon' });
        btn.set_child(icon);
        if (onIcon) btn.connect('clicked', onIcon);
        stack.add_child(btn);
        row.add_child(stack);
        let val = label('', 'nn-cc-slider-val');
        row.add_child(val);

        let item = { row, slider, icon, btn, val, dragging: false, syncing: false };
        slider.connect('drag-begin', () => { item.dragging = true; });
        slider.connect('drag-end', () => { item.dragging = false; });
        slider.connect('notify::value', () => {
            if (item.syncing)
                return;
            let v = Math.round(slider.value * 100);
            val.set_text(`${v}%`);
            onChange(v);
            item.onValue?.(v);
        });
        item.set = v => {
            if (item.dragging)
                return;
            item.syncing = true;
            slider.value = Math.max(0, Math.min(1, v / 100));
            item.syncing = false;
            val.set_text(`${Math.round(v)}%`);
        };
        return item;
    },

    // A labelled usage bar. The fill is scaled, never resized, so a refresh
    // costs one transform per meter.
    _ccMeter(parent, name) {
        let row = new St.BoxLayout({ style_class: 'nn-cc-meter', x_expand: true });
        row.add_child(label(name, 'nn-cc-meter-name'));
        let track = new St.Widget({ style_class: 'nn-cc-track', layout_manager: new Clutter.BinLayout(),
            x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        let fill = new St.Widget({ style_class: 'nn-cc-fill', x_expand: true, y_expand: true });
        fill.set_pivot_point(0, 0.5);
        fill.scale_x = 0;
        track.add_child(fill);
        row.add_child(track);
        let val = label('', 'nn-cc-meter-val');
        row.add_child(val);
        parent.add_child(row);
        return { fill, val, hot: null };
    },

    _setMeter(m, pct, animate) {
        if (!m) return;
        pct = Math.max(0, Math.min(100, Math.round(pct)));
        m.val.set_text(`${pct}%`);
        let hot = pct >= HOT;
        if (hot !== m.hot) {
            m.hot = hot;
            m.fill.set_style(`background-color: ${hot ? '#ff9f0a' : accentHex()};`);
        }
        m.fill.remove_transition('scale-x');
        if (animate && St.Settings.get().enable_animations)
            m.fill.ease({ scale_x: pct / 100, duration: 500, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
        else
            m.fill.scale_x = pct / 100;
    },

    _updateSystemTabMeters(animate = true) {
        if (this._destroyed) return;
        this._syncTraySliders();
        let m = this._trayMeters;
        if (!m) return;
        this._setMeter(m.cpu, this._system.getCpuUsage(), animate);
        this._setMeter(m.ram, this._system.getRamUsage(), animate);
        this._setMeter(m.disk, this._system.getDiskUsage(), animate);
        m.net.down.set_text(this._system.getNetDownLabel());
        m.net.up.set_text(this._system.getNetUpLabel());
    },

    _interfaceSettings() {
        this._interface ??= Gio.Settings.new('org.gnome.desktop.interface');
        return this._interface;
    },

    // Press the system's own Dark Style switch, so whatever the distro does
    // with it happens too (Ubuntu also swaps the Yaru GTK and icon themes).
    _toggleDarkStyle() {
        let toggle = Main.panel.statusArea.quickSettings?._darkMode?.quickSettingsItems?.[0];
        if (toggle) {
            toggle.emit('clicked', Clutter.BUTTON_PRIMARY);
            return;
        }
        let s = this._interfaceSettings();
        s.set_string('color-scheme', s.get_string('color-scheme') === 'prefer-dark' ? 'default' : 'prefer-dark');
    },

    _toggleHotspot() {
        let info = this._system.getWifiInfo();
        if (!info.enabled)
            return;
        this._markShortcut('hotspot', !info.hotspot);
        this._system.setHotspotEnabled(!info.hotspot, (ok, detail) => {
            if (ok && detail && detail.ssid)
                this._notifyTransient('Hotspot is on',
                    `Network: ${detail.ssid}\nPassword: ${detail.password}`);
            // This adapter can only share a channel for AP+client on 2.4 GHz.
            if (ok && detail && detail.concurrent === false)
                Main.notify('NotchNux Hotspot',
                    'Wi-Fi was on a 5 GHz channel, which can\'t host a hotspot. ' +
                    'The hotspot started on 2.4 GHz and the Wi-Fi connection was dropped ' +
                    '(this adapter has a single radio).');
            this._scheduleTrayReRender();
        });
    },

    // Restyle every toggle from live state. Cheap; called after any change.
    _syncTrayToggles() {
        let ui = this._trayUi;
        if (!ui) return;
        for (let [id, tile] of Object.entries(ui.tiles)) {
            let [on, sub, icon] = this._trayTileState(id);
            tile.update(on, sub, icon ?? TRAY_TILES.find(t => t.id === id).icon);
        }
        let c = ui.conn;
        if (!c) return;
        let wifi = this._system.getWifiInfo();
        c.wifi.setEnabled(wifi.available);
        c.wifi.update(wifi.enabled && !wifi.hotspot,
            !wifi.available ? 'Unavailable' : !wifi.enabled ? 'Off'
                : wifi.hotspot ? 'Sharing as hotspot' : wifi.connected ? (wifi.ssid ?? 'Connected') : 'Not connected',
            wifi.enabled ? 'network-wireless-signal-excellent-symbolic' : 'network-wireless-offline-symbolic');

        let btOn = this._system.getBluetoothPowered();
        let connected = this._system.getBluetoothDevices(() => this._queueTrayCardsRefresh()).filter(d => d.connected);
        c.bt.update(btOn,
            !btOn ? 'Off' : connected.length === 1 ? connected[0].name
                : connected.length ? `${connected.length} connected` : 'On',
            btOn ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic');

        this._markShortcut('hotspot', wifi.hotspot, wifi.available && wifi.enabled);
        this._markShortcut('air', this._system.getAirplaneMode());
    },

    _syncTraySliders() {
        let s = this._trayUi?.sliders;
        if (!s) return;
        if (s.volume) {
            let muted = this._system.isMuted;
            let vol = this._system.volume;
            s.volume.set(muted ? 0 : vol);
            s.volume.icon.icon_name = muted || vol === 0 ? 'audio-volume-muted-symbolic'
                : vol < 34 ? 'audio-volume-low-symbolic'
                : vol < 67 ? 'audio-volume-medium-symbolic' : 'audio-volume-high-symbolic';
        }
        if (!s.bright) return;
        let b = this._system.getBrightness();
        s.bright.row.visible = b !== null;
        if (b !== null)
            s.bright.set(b);
    },

    // (Re)build the DEVICES list from the current snapshots. Cheap: a few rows.
    _fillTrayDevices() {
        let ui = this._trayUi;
        if (!ui?.devList) return;
        let bat = this._system.getBatteryInfo();
        let level = Math.max(0, Math.min(100, Math.round((bat.percentage ?? 100) / 10) * 10));
        let batIcon = `battery-level-${level}${bat.isCharging ? (level === 100 ? '-charged' : '-charging') : ''}-symbolic`;
        let rows = [{ name: 'This device', icon: batIcon, pct: bat.percentage }];
        for (let d of this._system.getBluetoothDevices(() => this._queueTrayCardsRefresh())) {
            rows.push({ name: d.name, icon: d.icon, pct: d.percentage,
                status: d.dbusPath ? (d.connected ? 'Connected' : 'Paired') : null,
                dbusPath: d.dbusPath, connected: d.connected, bluetooth: !!d.dbusPath });
        }
        // Connected accessories first, then paired ones.
        rows = [rows[0], ...rows.slice(1).sort((a, b) => (b.connected ? 1 : 0) - (a.connected ? 1 : 0))];
        let sig = JSON.stringify(rows.map(r => [r.name, r.pct, r.status]));
        if (sig === ui.devSig)
            return;
        ui.devSig = sig;
        ui.devList.destroy_all_children();
        if (rows.length === 1)
            rows.push({ name: 'No accessories', icon: 'bluetooth-disconnected-symbolic', pct: null });
        for (let d of rows.slice(0, DEV_CAP))
            ui.devList.add_child(this._buildDeviceRow(d));
        let extra = rows.length - DEV_CAP;
        if (extra > 0)
            ui.devList.add_child(this._buildMoreRow(`+${extra} more…`, () => this._openBluetoothScanOverlay()));
    },

    // Refresh the toggles and device list on the next idle, coalescing bursts
    // of BlueZ / UPower / NetworkManager change callbacks.
    _queueTrayCardsRefresh() {
        if (this._trayCardsId || this._destroyed)
            return;
        this._trayCardsId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._trayCardsId = 0;
            if (!this._trayUi || !this.isExpanded || this._activeTab !== 'system')
                return GLib.SOURCE_REMOVE;
            this._syncTrayToggles();
            let before = this._trayUi.devSig;
            this._fillTrayDevices();
            if (this._trayUi.devSig !== before)
                this._resizeToContent();
            return GLib.SOURCE_REMOVE;
        });
    },
};

export function installTray(proto) {
    for (let [name, fn] of Object.entries(TrayFeatures))
        proto[name] = fn;
}
