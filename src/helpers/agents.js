// AI agents in the notch. An agent (a voice assistant, a coding agent, …) is a
// separate program that connects to a socket here and says what it is doing;
// the notch draws it and sends back which of its buttons was pressed. Nothing
// here knows any agent by name. The messages are described in docs/agents.md.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { logError } from './log.js';

export const PROTOCOL = 1;
// What an agent can be doing, and what is written when it sends no label.
export const AGENT_STATES = {
    idle: 'Ready',
    listening: 'Listening',
    thinking: 'Thinking',
    working: 'Working',
    speaking: 'Speaking',
    paused: 'Paused',
    muted: 'Muted',
    error: 'Something went wrong',
};
// Worth room in the pill; in the others only the agent's dot shows.
export const ACTIVE_STATES = ['listening', 'thinking', 'working', 'speaking', 'paused', 'error'];

const DEFAULT_COLOR = '#8fb8f6';
const DEFAULT_ICON = 'audio-input-microphone-symbolic';
const MAX_LINE = 16 * 1024;
const MAX_CLIENTS = 8;
const MAX_ACTIONS = 4;
const MAX_WAITING = 64;     // unread messages before a stuck agent is dropped
const isId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,31}$/.test(value);

const text = (value, max) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const iconName = (value, fallback) => typeof value === 'string' && /^[\w.+-]{1,80}$/.test(value) ? value : fallback;

// A line from an agent -> a message with only known, bounded fields. Throws
// with a reason the agent's author can use.
export function parseMessage(line) {
    let m;
    try {
        m = JSON.parse(line);
    } catch (e) {
        throw new Error('not JSON');
    }
    switch (m?.type) {
    case 'hello':
        if (!isId(m.id))
            throw new Error('hello needs an id of a-z, 0-9 and "-", at most 32 characters');
        return { type: 'hello', id: m.id, name: text(m.name, 24) || m.id,
            color: /^#[0-9a-f]{6}$/i.test(m.color) ? m.color.toLowerCase() : DEFAULT_COLOR,
            icon: iconName(m.icon, DEFAULT_ICON) };
    case 'state':
        if (!Object.hasOwn(AGENT_STATES, m.state))
            throw new Error(`state must be one of: ${Object.keys(AGENT_STATES).join(', ')}`);
        return { type: 'state', state: m.state, label: text(m.label, 24) || AGENT_STATES[m.state],
            hint: text(m.hint, 120), heard: text(m.heard, 400), reply: text(m.reply, 400),
            actions: (Array.isArray(m.actions) ? m.actions : [])
                .filter(a => isId(a?.id) && text(a.label, 40)).slice(0, MAX_ACTIONS)
                .map(a => ({ id: a.id, label: text(a.label, 40), icon: iconName(a.icon, 'media-record-symbolic') })) };
    case 'level':
        if (!Number.isFinite(m.level))
            throw new Error('level must be a number from 0 to 1');
        return { type: 'level', level: Math.max(0, Math.min(1, m.level)) };
    }
    throw new Error('type must be hello, state or level');
}

export function socketPath() {
    return GLib.getenv('NOTCHNUX_AGENTS_SOCKET') ||
        GLib.build_filenamev([GLib.get_user_runtime_dir(), 'notchnux-agents.sock']);
}

// One connected program.
class Client {
    constructor(connection, { onLine, onGone }) {
        this._connection = connection;
        this._onLine = onLine;
        this._onGone = onGone;
        this._cancellable = new Gio.Cancellable();
        this._bytes = [];
        this._waiting = [];
        this._writing = false;
        this.agent = null;
        this._read();
    }

    _read() {
        this._connection.get_input_stream().read_bytes_async(4096, GLib.PRIORITY_DEFAULT, this._cancellable, (s, res) => {
            let chunk;
            try {
                chunk = s.read_bytes_finish(res).toArray();
            } catch (e) {
                this.close();
                return;
            }
            if (this.closed)
                return;
            if (!chunk.length) {
                this.close();
                return;
            }
            for (let b of chunk) {
                if (b !== 10) {
                    this._bytes.push(b);
                    continue;
                }
                let line = new TextDecoder().decode(Uint8Array.from(this._bytes));
                this._bytes = [];
                if (line.trim())
                    this._onLine(this, line);
                if (this.closed)
                    return;
            }
            if (this._bytes.length > MAX_LINE) {
                this.close();
                return;
            }
            this._read();
        });
    }

    send(message) {
        if (this.closed)
            return;
        if (this._waiting.length >= MAX_WAITING) {
            this.close();
            return;
        }
        this._waiting.push(`${JSON.stringify(message)}\n`);
        this._write();
    }

    _write() {
        if (this._writing || !this._waiting.length || this.closed)
            return;
        this._writing = true;
        let bytes = new TextEncoder().encode(this._waiting.shift());
        this._connection.get_output_stream().write_all_async(bytes, GLib.PRIORITY_DEFAULT, this._cancellable, (s, res) => {
            this._writing = false;
            try {
                s.write_all_finish(res);
            } catch (e) {
                this.close();
                return;
            }
            this._write();
        });
    }

    close() {
        if (this.closed)
            return;
        this.closed = true;
        this._cancellable.cancel();
        this._connection.close_async(GLib.PRIORITY_DEFAULT, null, null);
        this._onGone(this);
    }
}

export class AgentHub {
    // onJoined(agent), onLeft(agent), onChanged(agent), onLevel(agent)
    constructor(callbacks) {
        this._cb = callbacks;
        this._clients = new Set();
        this._shown = new Set();
        this._service = null;
        // id -> { id, name, color, icon, state, label, hint, heard, reply, actions, level }
        this.agents = new Map();
    }

    start() {
        if (this._service)
            return;
        let path = socketPath();
        let address = Gio.UnixSocketAddress.new(path);
        try {
            if (GLib.file_test(path, GLib.FileTest.EXISTS)) {
                // Left behind by a crash, or in use by another shell?
                let used = null;
                try {
                    used = new Gio.SocketClient().connect(address, null);
                } catch (e) {}
                if (used) {
                    used.close(null);
                    logError('AI agents are off here: another notch has them', new Error(path));
                    return;
                }
                Gio.File.new_for_path(path).delete(null);
            }
            let service = new Gio.SocketService();
            service.add_address(address, Gio.SocketType.STREAM, Gio.SocketProtocol.DEFAULT, null);
            GLib.chmod(path, 0o600);    // only this user's programs
            this._incomingId = service.connect('incoming', (s, connection) => {
                this._accept(connection);
                return true;
            });
            service.start();
            this._service = service;
            this._path = path;
        } catch (e) {
            logError('AI agents cannot connect', e);
        }
    }

    stop() {
        if (!this._service)
            return;
        this._service.disconnect(this._incomingId);
        this._service.stop();
        this._service.close();
        this._service = null;
        try {
            Gio.File.new_for_path(this._path).delete(null);
        } catch (e) {}
        for (let client of [...this._clients])
            client.close();
    }

    destroy() {
        this._cb = {};
        this.stop();
    }

    // Which agents the user has added. The others are told that nobody sees them.
    setShown(ids) {
        this._shown = new Set(ids);
        for (let client of this._clients)
            this._tellShown(client);
    }

    act(id, action) {
        for (let client of this._clients) {
            if (client.agent?.id === id)
                client.send({ type: 'action', action });
        }
    }

    _tellShown(client) {
        if (!client.agent)
            return;
        let shown = this._shown.has(client.agent.id);
        if (client.shown === shown)
            return;
        client.shown = shown;
        client.send({ type: 'shown', shown, protocol: PROTOCOL });
    }

    _accept(connection) {
        if (this._clients.size >= MAX_CLIENTS) {
            connection.close_async(GLib.PRIORITY_DEFAULT, null, null);
            return;
        }
        this._clients.add(new Client(connection, {
            onLine: (client, line) => {
                let message;
                try {
                    message = parseMessage(line);
                } catch (e) {
                    client.send({ type: 'error', message: e.message });
                    return;
                }
                try {
                    this._onMessage(client, message);
                } catch (e) {
                    logError('AI agent message failed', e);
                }
            },
            onGone: client => {
                this._clients.delete(client);
                let agent = client.agent;
                if (agent && this.agents.get(agent.id) === agent) {
                    this.agents.delete(agent.id);
                    this._cb.onLeft?.(agent);
                }
            },
        }));
    }

    _onMessage(client, { type, ...fields }) {
        if (type === 'hello') {
            if (client.agent) {
                client.send({ type: 'error', message: 'hello was already said' });
                return;
            }
            // Started again: the newest one counts.
            for (let other of [...this._clients]) {
                if (other.agent?.id === fields.id)
                    other.close();
            }
            client.agent = { ...fields, state: 'idle', label: AGENT_STATES.idle, hint: '', heard: '', reply: '', actions: [], level: 0 };
            this.agents.set(fields.id, client.agent);
            this._cb.onJoined?.(client.agent);
            this._tellShown(client);
            return;
        }
        if (!client.agent) {
            client.send({ type: 'error', message: 'say hello first' });
            return;
        }
        if (type === 'level') {
            client.agent.level = fields.level;
            this._cb.onLevel?.(client.agent);
            return;
        }
        Object.assign(client.agent, fields, { level: 0 });
        this._cb.onChanged?.(client.agent);
    }
}
