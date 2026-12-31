// Moving the notch along the top edge: hold the closed pill, or the top row of
// the open notch, then drag. The place is kept as a share of the free width,
// 0 at the left end, 1 at the right, so whatever width the island has it stays
// on the screen, and at an end it grows inwards.

import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { SHOULDER_SIZE } from '../helpers/island.js';

const HOLD_MS = 350;
const SLOP = 8;          // px the pointer may wander while holding
const SNAP = 28;         // px from the middle that count as the middle
const LIFT = 1.05;
const { EventType } = Clutter;

const MoveFeatures = {
    // Left edge of the island when it is `width` wide.
    _islandX(width) {
        let m = Main.layoutManager.primaryMonitor;
        let at = this._move?.at ?? this._config.pillPosition;
        // Room for the shoulders beside it, unless it is right in the middle.
        let free = m.width - width - 2 * SHOULDER_SIZE;
        if (free <= 0 || at === 0.5)
            return m.x + Math.floor((m.width - width) / 2);
        return m.x + SHOULDER_SIZE + Math.round(free * at);
    },

    // Every event inside the island comes by here first. True = it was ours.
    _onMoveEvent(event) {
        let type = event.type();
        let touch = [EventType.TOUCH_BEGIN, EventType.TOUCH_UPDATE, EventType.TOUCH_END, EventType.TOUCH_CANCEL].includes(type);
        if (type === EventType.TOUCH_BEGIN || (type === EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_PRIMARY)) {
            if (this._move)
                return this._move.dragging;
            this._startHold(event, touch);
            return false;
        }
        let move = this._move;
        if (!move || move.touch !== touch)
            return false;
        switch (type) {
        case EventType.MOTION:
        case EventType.TOUCH_UPDATE: {
            let [x, y] = event.get_coords();
            if (move.dragging)
                this._dragTo(x);
            else if (Math.hypot(x - move.x, y - move.y) > SLOP)
                this._endMove();
            else
                move.lastX = x;
            return move.dragging;
        }
        case EventType.BUTTON_RELEASE:
        case EventType.TOUCH_END:
        case EventType.TOUCH_CANCEL: {
            let { dragging, opens } = move;
            this._endMove();
            // A click on the closed pill, which waited for this.
            if (opens && !dragging && !this.isExpanded) {
                this._untuckForExpand();
                this.expand();
            }
            return dragging;
        }
        }
        return false;
    },

    _startHold(event, touch) {
        if (this._kbGrab || this._peekActive || this._dropHold || this._anyOwnedMenuOpen())
            return;
        let target = global.stage.get_event_actor(event);
        if (this.isExpanded && !this._isDescendantOf(target, this._headerWrap))
            return;
        let button = target;
        while (button && button !== this && !(button instanceof St.Button))
            button = button.get_parent();
        let [x, y] = event.get_coords();
        // Pointing at the pill opens it; not while it is being held.
        this._clearHoverTimers();
        this._move = { x, y, lastX: x, touch, dragging: false, opens: false, at: null,
            button: button instanceof St.Button ? button : null };
        this._move.holdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOLD_MS, () => {
            this._move.holdId = 0;
            this._startDrag();
            return GLib.SOURCE_REMOVE;
        });
    },

    // The press reached the pill itself, not a button in it: open on release.
    _openOnRelease() {
        if (!this._move)
            return false;
        this._move.opens = true;
        return true;
    },

    _startDrag() {
        let move = this._move;
        // The button under the pointer must not count this as a click.
        move.button?.fake_release?.();
        move.at = this._config.pillPosition;
        move.grip = this.isExpanded ? 0.5 : Math.max(0, Math.min(1, (move.lastX - this.x) / this.width));
        move.dragging = true;
        move.grab = global.stage.grab(this);
        this._untuckForExpand();   // a tucked island comes out
        if (this.isExpanded)
            this.collapse();
        this._clearHoverTimers();
        this._cancelIdleTuck();
        this._scaleIsland(LIFT);
        this._dragTo(move.lastX);
    },

    _scaleIsland(scale) {
        this._surface.set_pivot_point(0.5, 0);
        this._surface.ease({ scale_x: scale, scale_y: scale, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
    },

    _dragTo(pointerX) {
        let m = Main.layoutManager.primaryMonitor;
        // A call or a notification took the island over.
        if (!m || this._peekActive || this.isExpanded) {
            this._endMove();
            return;
        }
        let move = this._move;
        let { width } = this._restGeometry();
        let free = m.width - width - 2 * SHOULDER_SIZE;
        let x = pointerX - move.grip * width - m.x - SHOULDER_SIZE;
        move.at = free <= 0 || Math.abs(x - free / 2) < SNAP ? 0.5 : Math.max(0, Math.min(1, x / free));
        this._springToRest({ duration: 170 });
    },

    _endMove() {
        let move = this._move;
        if (!move)
            return;
        this._move = null;
        if (move.holdId)
            GLib.Source.remove(move.holdId);
        if (!move.dragging)
            return;
        move.grab.dismiss();
        if (this._destroyed)
            return;
        this._setPillPosition(move.at);
        this._scaleIsland(1);
        this._pointerInside = this._pointerIsOverWidget();
        // Still resting on it after the drop is no wish to open it.
        this._justMoved = this._pointerInside;
        this._updateTuck();
    },

    _setPillPosition(at) {
        this._writeConfig(c => c.setPillPosition(at));
        this._springToRest({ duration: 320 });
    },
};

export function installMove(proto) {
    Object.assign(proto, MoveFeatures);
}
