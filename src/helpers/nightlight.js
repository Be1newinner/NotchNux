// Night Light that can start now. GNOME's own switch only turns the schedule
// on, so in the daytime pressing it shows nothing. Here, turning it on outside
// the schedule moves the start to this minute; the user's own schedule comes
// back by itself once its hours begin, or when Night Light is turned off.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SCHEMA = 'org.gnome.settings-daemon.plugins.color';
const AUTO = 'night-light-schedule-automatic';
const FROM = 'night-light-schedule-from';
const TO = 'night-light-schedule-to';

// Is `now` between two times of day (hours), over midnight or not?
export function within(now, from, to) {
    return from <= to ? now >= from && now < to : now >= from || now < to;
}

export function hourNow(date = new Date()) {
    return date.getHours() + date.getMinutes() / 60;
}

// 20 -> "8 PM", 6.5 -> "6:30 AM"
export function hourText(hour) {
    let minutes = Math.round(hour * 60) % 1440;
    let h = Math.floor(minutes / 60), m = minutes % 60;
    return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

export class NightLight {
    // `load`/`save` keep the user's schedule while ours is in its place.
    // `onChange` runs when Night Light changes, here or in Settings.
    constructor({ load, save, onChange }) {
        this._load = load;
        this._save = save;
        let found = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
        this._settings = found ? Gio.Settings.new(SCHEMA) : null;
        this._changedId = this._settings?.connect('changed', () => onChange());
        this._cancellable = new Gio.Cancellable();
        this._proxy = null;
        Gio.DBusProxy.new_for_bus(Gio.BusType.SESSION, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null,
            'org.gnome.SettingsDaemon.Color', '/org/gnome/SettingsDaemon/Color', 'org.gnome.SettingsDaemon.Color',
            this._cancellable, (o, res) => {
                try {
                    this._proxy = Gio.DBusProxy.new_for_bus_finish(res);
                } catch (e) {}   // cancelled, or no such service: times below still work
            });
    }

    get available() {
        return !!this._settings && global.backend.get_monitor_manager().night_light_supported;
    }

    _prop(name) {
        return this._proxy?.get_cached_property(name)?.deepUnpack();
    }

    // The hours in force: sunset to sunrise when automatic and known.
    _hours() {
        let s = this._settings;
        let sunset = this._prop('Sunset') ?? -1, sunrise = this._prop('Sunrise') ?? -1;
        if (s.get_boolean(AUTO) && sunset >= 0 && sunrise >= 0)
            return [sunset, sunrise];
        return [s.get_double(FROM), s.get_double(TO)];
    }

    // Is the screen warm now?
    get on() {
        return this._settings.get_boolean('night-light-enabled') && !this._prop('DisabledUntilTomorrow') &&
            within(hourNow(), ...this._hours());
    }

    // The line under the button's name.
    get text() {
        let [from, to] = this._hours();
        if (this.on)
            return `Until ${hourText(to)}`;
        return this._settings.get_boolean('night-light-enabled') && !this._prop('DisabledUntilTomorrow')
            ? `From ${hourText(from)}` : 'Off';
    }

    toggle() {
        let s = this._settings;
        if (this.on) {
            this._restore();
            s.set_boolean('night-light-enabled', false);
            return;
        }
        if (this._prop('DisabledUntilTomorrow')) {
            this._proxy.set_cached_property('DisabledUntilTomorrow', new GLib.Variant('b', false));
            this._proxy.call('org.freedesktop.DBus.Properties.Set', new GLib.Variant('(ssv)',
                ['org.gnome.SettingsDaemon.Color', 'DisabledUntilTomorrow', new GLib.Variant('b', false)]),
            Gio.DBusCallFlags.NONE, -1, null, null);
        }
        let now = hourNow();
        let [from, to] = this._hours();
        if (!within(now, from, to)) {
            // Already ours and run out: keep the user's schedule, not ours.
            this._restore();
            this._save({ auto: s.get_boolean(AUTO), from: s.get_double(FROM), to: s.get_double(TO), start: now, begins: from });
            s.set_double(TO, to);
            s.set_double(FROM, now);
            s.set_boolean(AUTO, false);
        }
        s.set_boolean('night-light-enabled', true);
    }

    // Every minute: hand back the user's schedule as soon as nobody can tell,
    // when its own hours have begun or ours are over.
    tick() {
        let kept = this._load();
        if (!kept || !this._settings)
            return;
        let now = hourNow(), to = this._settings.get_double(TO);
        if (within(now, kept.begins, to) || !within(now, kept.start, to))
            this._restore();
    }

    _restore() {
        let kept = this._load();
        if (!kept)
            return;
        this._save(null);
        let s = this._settings;
        // Changed in Settings since: that is the user's schedule now.
        if (s.get_boolean(AUTO) || Math.abs(s.get_double(FROM) - kept.start) > 0.001)
            return;
        s.set_double(FROM, kept.from);
        s.set_double(TO, kept.to);
        s.set_boolean(AUTO, kept.auto);
    }

    destroy() {
        this._cancellable.cancel();
        if (this._changedId)
            this._settings.disconnect(this._changedId);
        this._changedId = 0;
        this._proxy = null;
    }
}
