// Edit mode of the Tray tab: arrange, add and remove its buttons, shortcuts and sections,
// like Control Center on a phone. Every change is saved as it is made.

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { TRAY_TILES, TRAY_SECTIONS, TRAY_SHORTCUTS, agentOfSection } from '../helpers/config.js';
import { addPressFeedback } from '../helpers/motion.js';
import { accentHex } from '../helpers/widgets.js';

const GAP = 10;
const DRAG_START = 5;   // px of travel before a press becomes a drag
const BADGE_HIT = 26;   // corner that counts as the remove badge

// A board of cards: the ones in use first, then the ones that can be added.
// Drag a card in use to move it, press its badge to remove it, press an unused
// card to add it. `get`/`set` read and save the ids in use.
function makeBoard({ defs, get, set, cols, width, cellHeight, vertical, onResize }) {
    let cellWidth = Math.floor((width - (cols - 1) * GAP) / cols);
    let board = new St.Widget({ layout_manager: new Clutter.FixedLayout(), width,
        height: Math.ceil(defs.length / cols) * (cellHeight + GAP) - GAP });
    let used = get();
    let cells = new Map();
    let drag = null;

    let order = () => [...used, ...defs.map(d => d.id).filter(id => !used.includes(id))];
    let slot = i => [(i % cols) * (cellWidth + GAP), Math.floor(i / cols) * (cellHeight + GAP)];

    let layout = animate => {
        order().forEach((id, i) => {
            let { cell, badge, badgeIcon } = cells.get(id);
            let on = used.includes(id);
            badgeIcon.icon_name = on ? 'list-remove-symbolic' : 'list-add-symbolic';
            badge.set_style(on ? null : `background-color: ${accentHex()}; color: #000;`);
            cell.accessible_name = `${on ? 'Remove' : 'Add'} ${cells.get(id).label}`;
            if (on) cell.remove_style_class_name('nn-edit-off');
            else cell.add_style_class_name('nn-edit-off');
            if (drag?.id === id)
                return;
            let [x, y] = slot(i);
            cell.remove_all_transitions();
            if (animate && St.Settings.get().enable_animations)
                cell.ease({ x, y, duration: 220, mode: Clutter.AnimationMode.EASE_OUT_CUBIC });
            else
                cell.set_position(x, y);
        });
    };

    let toggle = id => {
        used = used.includes(id) ? used.filter(u => u !== id) : [...used, id];
        set(used);
        layout(true);
        onResize?.();
    };

    let endDrag = apply => {
        let d = drag;
        if (!d)
            return;
        drag = null;
        d.grab.dismiss();
        let { cell } = cells.get(d.id);
        cell.remove_style_class_name('nn-edit-drag');
        if (d.moved) {
            set(used);
            layout(true);
        } else if (apply && (d.onBadge || !used.includes(d.id))) {
            toggle(d.id);
        }
    };

    for (let def of defs) {
        let cell = new St.Widget({ style_class: 'nn-cc-card nn-edit-cell', reactive: true, can_focus: true,
            track_hover: true, layout_manager: new Clutter.BinLayout(), width: cellWidth, height: cellHeight });
        let box = new St.BoxLayout({ style_class: 'nn-edit-body', x_expand: true, y_expand: true,
            orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL });
        box.add_child(new St.Icon({ icon_name: def.icon, icon_size: 16,
            x_align: Clutter.ActorAlign.START, y_align: Clutter.ActorAlign.CENTER, y_expand: true }));
        let name = new St.Label({ text: def.label, style_class: 'nn-cc-name', y_align: Clutter.ActorAlign.CENTER });
        name.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        box.add_child(name);
        cell.add_child(box);
        let badge = new St.Bin({ style_class: 'nn-edit-badge', x_expand: true, y_expand: true,
            x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.START });
        let badgeIcon = new St.Icon({ icon_size: 10 });
        badge.set_child(badgeIcon);
        cell.add_child(badge);
        cells.set(def.id, { cell, badge, badgeIcon, label: def.label });
        board.add_child(cell);

        let press = event => {
            if (drag)
                return Clutter.EVENT_STOP;
            let [px, py] = event.get_coords();
            let [cx, cy] = cell.get_transformed_position();
            drag = { id: def.id, px, py, x: cell.x, y: cell.y, moved: false,
                onBadge: px > cx + cellWidth - BADGE_HIT && py < cy + BADGE_HIT,
                grab: global.stage.grab(cell) };
            return Clutter.EVENT_STOP;
        };
        let move = event => {
            if (drag?.id !== def.id)
                return Clutter.EVENT_PROPAGATE;
            let [px, py] = event.get_coords();
            let dx = px - drag.px, dy = py - drag.py;
            if (!drag.moved) {
                if (!used.includes(def.id) || Math.hypot(dx, dy) < DRAG_START)
                    return Clutter.EVENT_STOP;
                drag.moved = true;
                cell.remove_all_transitions();
                cell.add_style_class_name('nn-edit-drag');
                board.set_child_above_sibling(cell, null);
            }
            cell.set_position(drag.x + dx, drag.y + dy);
            // The slot under the card's middle, among the cards in use.
            let clamp = (v, max) => Math.max(0, Math.min(max, v));
            let col = clamp(Math.round(cell.x / (cellWidth + GAP)), cols - 1);
            let row = clamp(Math.round(cell.y / (cellHeight + GAP)), Math.ceil(used.length / cols) - 1);
            let to = Math.min(row * cols + col, used.length - 1);
            if (to !== used.indexOf(def.id)) {
                used = used.filter(u => u !== def.id);
                used.splice(to, 0, def.id);
                layout(true);
            }
            return Clutter.EVENT_STOP;
        };
        cell.connect('button-press-event', (a, ev) =>
            ev.get_button() === Clutter.BUTTON_PRIMARY ? press(ev) : Clutter.EVENT_PROPAGATE);
        cell.connect('motion-event', (a, ev) => move(ev));
        cell.connect('button-release-event', () => {
            endDrag(true);
            return Clutter.EVENT_STOP;
        });
        cell.connect('touch-event', (a, ev) => {
            switch (ev.type()) {
            case Clutter.EventType.TOUCH_BEGIN: return press(ev);
            case Clutter.EventType.TOUCH_UPDATE: return move(ev);
            case Clutter.EventType.TOUCH_END: endDrag(true); return Clutter.EVENT_STOP;
            default: endDrag(false); return Clutter.EVENT_STOP;
            }
        });
        cell.connect('key-press-event', (a, ev) => {
            if (![Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(ev.get_key_symbol()))
                return Clutter.EVENT_PROPAGATE;
            toggle(def.id);
            return Clutter.EVENT_STOP;
        });
    }
    // Closed mid-drag: never leave the pointer grabbed.
    board.connect('destroy', () => {
        drag?.grab.dismiss();
        drag = null;
    });
    layout(false);
    return board;
}

const TrayEditFeatures = {
    _setTrayEdit(on) {
        this._trayEdit = on;
        if (this._activeTab === 'system' && this.isExpanded)
            this._renderActiveTab();
        this._resizeToContent();
    },

    // The sections to show. The top-bar strip also has its own switch in
    // Preferences; both have to be on.
    _traySections() {
        return this._config.traySections.filter(id => id !== 'topbar' || this._config.isFeatureEnabled('mirrorTray'));
    },

    _saveTraySections(ids) {
        let before = this._addedAgents();
        this._writeConfig(c => c.setTraySections(ids));
        let after = this._addedAgents();
        for (let id of before.filter(a => !after.includes(a)))
            this._writeConfig(c => c.setAgentDeclined(id, true));
        for (let id of after.filter(a => !before.includes(a)))
            this._writeConfig(c => c.setAgentDeclined(id, false));
        this._syncAgents();
        if (ids.includes('topbar') && !this._config.isFeatureEnabled('mirrorTray'))
            this._writeConfig(c => c.setFeatureEnabled('mirrorTray', true));
    },

    _renderTrayEdit() {
        let panel = new St.BoxLayout({ style_class: 'notchnux-panel nn-edit', orientation: Clutter.Orientation.VERTICAL, x_expand: true });
        let head = new St.BoxLayout({ style_class: 'nook-section-head nn-edit-head', x_expand: true });
        head.add_child(new St.Label({ text: 'Edit Tray', style_class: 'nook-section-title', y_align: Clutter.ActorAlign.CENTER }));
        head.add_child(new St.Label({ text: 'Drag to arrange', style_class: 'nook-card-meta',
            x_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER }));
        let chip = (label, onClick, style = null) => {
            let b = new St.Button({ style_class: 'nook-chip', label, style, can_focus: true, y_align: Clutter.ActorAlign.CENTER });
            b.connect('clicked', onClick);
            addPressFeedback(b);
            head.add_child(b);
        };
        chip('Reset', () => {
            this._writeConfig(c => c.resetTray());
            this._renderActiveTab();
        });
        chip('Done', () => this._setTrayEdit(false), `background-color: ${accentHex()}; color: #000;`);
        panel.add_child(head);

        let width = this._dashWidth() - 44;   // the dashboard's side padding
        let add = (title, opts) => {
            panel.add_child(new St.Label({ text: title, style_class: 'nook-card-eyebrow' }));
            panel.add_child(makeBoard({ width, ...opts }));
        };
        add('BUTTONS', { defs: TRAY_TILES, cols: 5, cellHeight: 62, vertical: true,
            get: () => this._config.trayTiles,
            set: ids => this._writeConfig(c => c.setTrayTiles(ids)) });
        // Apps that aren't installed are neither shown nor offered.
        let shortcuts = TRAY_SHORTCUTS.filter(s => this._shortcutAvailable(s.id));
        add('SHORTCUTS', { defs: shortcuts, cols: 5, cellHeight: 54, vertical: true,
            get: () => this._config.trayShortcuts.filter(id => shortcuts.some(s => s.id === id)),
            set: ids => this._writeConfig(c => c.setTrayShortcuts(ids)) });
        add('SECTIONS', { defs: [...this._agentSectionDefs(), ...TRAY_SECTIONS], cols: 4, cellHeight: 42, vertical: false,
            get: () => this._traySections().filter(id => !agentOfSection(id) || this._agentSectionDefs().some(d => d.id === id)),
            set: ids => this._saveTraySections(ids) });
        this._mount(panel);
    },
};

export function installTrayEdit(proto) {
    for (let [name, fn] of Object.entries(TrayEditFeatures))
        proto[name] = fn;
}
