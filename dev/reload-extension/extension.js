// Developer helper for NotchNux. GNOME Shell imports an extension's modules
// once per login, by URL. dev/reload.sh puts each build in a folder of its own,
// so importing it from there runs the new code; this extension then swaps it
// in for the running NotchNux. Every reload keeps the old modules in memory
// until the next login.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

const UUID = 'notchnux@adityasah.programs';
const ACTIVE = 1;   // ExtensionState.ACTIVE
const OBJECT_PATH = '/programs/adityasah/NotchNuxDev';
const IFACE = `<node><interface name="programs.adityasah.NotchNuxDev">
  <method name="Reload"><arg type="s" direction="in" name="build"/><arg type="s" direction="out" name="result"/></method>
</interface></node>`;

const sleep = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

export default class NotchNuxDev extends Extension {
    enable() {
        this._dbus = Gio.DBusExportedObject.wrapJSObject(IFACE, this);
        this._dbus.export(Gio.DBus.session, OBJECT_PATH);
    }

    disable() {
        this._dbus.unexport();
        this._dbus = null;
    }

    async ReloadAsync([build], invocation) {
        try {
            if (this._busy)
                throw new Error('a reload is already running');
            this._busy = true;
            try {
                await this._reload(build);
            } finally {
                this._busy = false;
            }
            invocation.return_value(new GLib.Variant('(s)', ['ok']));
        } catch (e) {
            console.error(`NotchNux reload failed: ${e}\n${e?.stack ?? ''}`);
            invocation.return_dbus_error('programs.adityasah.NotchNuxDev.Failed', `${e}\n${e?.stack ?? ''}`);
        }
    }

    async _reload(build) {
        // Only ever load from our own cache folder.
        if (!/^\d+$/.test(build))
            throw new Error('bad build id');
        let file = Gio.File.new_for_path(GLib.build_filenamev(
            [GLib.get_user_cache_dir(), 'notchnux-dev', build, 'extension.js']));

        // Import first: a syntax error leaves the running notch alone.
        let module = await import(file.get_uri());

        let manager = Main.extensionManager;
        let ext = manager.lookup(UUID);
        if (ext?.state !== ACTIVE)
            throw new Error('NotchNux is not running; turn it on first');
        let old = ext.stateObj;
        let next = new module.default({ ...ext.metadata, dir: ext.dir, path: ext.path });

        old.disable();
        ext.stateObj = next;
        this._reloadStylesheet(manager, ext);
        try {
            next.enable();
            // The notch is built once its config has been read.
            for (let i = 0; i < 30 && !next._notch && ext.state === ACTIVE; i++)
                await sleep(100);
            if (!next._notch && ext.state === ACTIVE)
                throw new Error('the notch was not built; see: journalctl -b -o cat /usr/bin/gnome-shell');
        } catch (e) {
            try {
                next.disable();
            } catch (e2) {
                console.error(e2);
            }
            ext.stateObj = old;
            if (ext.state === ACTIVE)
                old.enable();
            throw e;
        }
    }

    _reloadStylesheet(manager, ext) {
        manager._unloadExtensionStylesheet(ext);
        manager._loadExtensionStylesheet(ext);
    }
}
