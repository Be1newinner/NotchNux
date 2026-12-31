// Run: gjs -m tests/agents-check.js  (exit 1 on the first failure)
// Messages of AI agents, and the socket with real connections.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { AgentHub, parseMessage } from '../src/helpers/agents.js';

let n = 0;
const eq = (a, b, what) => {
    n++;
    if (JSON.stringify(a) !== JSON.stringify(b)) {
        printerr(`FAIL: ${what}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
        imports.system.exit(1);
    }
};
const bad = m => {
    try {
        parseMessage(typeof m === 'string' ? m : JSON.stringify(m));
    } catch (e) {
        return true;
    }
    return false;
};
const parse = m => parseMessage(JSON.stringify(m));

eq(parse({ type: 'hello', id: 'lara', name: ' AI  Lara ', color: '#ABCDEF', icon: '../x' }),
    { type: 'hello', id: 'lara', name: 'AI Lara', color: '#abcdef', icon: 'audio-input-microphone-symbolic' }, 'hello is cleaned');
eq(['nope', 'null', '[]', '{}', { type: 'hello', id: 'A b' }, { type: 'hello' }, { type: 'state', state: 'toString' }, { type: 'level', level: 'x' }].map(bad),
    Array(8).fill(true), 'broken messages are refused');
eq([parse({ type: 'level', level: 7 }).level, parse({ type: 'level', level: -1 }).level], [1, 0], 'level stays in 0 to 1');
let s = parse({ type: 'state', state: 'listening', heard: 'x'.repeat(999), actions: [null, { id: 'a' }, ...Array(9).fill({ id: 'b', label: 'B', icon: 3 })] });
eq([s.label, s.heard.length, s.reply, s.actions.length, s.actions[0].icon], ['Listening', 400, '', 4, 'media-record-symbolic'], 'state has bounds and defaults');

let path = GLib.build_filenamev([GLib.get_tmp_dir(), `nn-agents-${new Gio.Credentials().get_unix_pid()}.sock`]);
GLib.setenv('NOTCHNUX_AGENTS_SOCKET', path, true);
let log = [];
let hub = new AgentHub({ onJoined: a => log.push(`+${a.id}`), onLeft: a => log.push(`-${a.id}`),
    onChanged: a => log.push(`${a.id}:${a.state}:${a.heard}`), onLevel: a => log.push(a.level) });
hub.start();
eq(Gio.File.new_for_path(path).query_info('unix::mode', 0, null).get_attribute_uint32('unix::mode') & 0o777, 0o600, 'only this user can connect');
let second = new AgentHub({});
second.start();
eq(second._service, null, 'a second notch leaves the first one alone');
second.stop();

let ctx = GLib.MainContext.default();
let wait = (done, what) => {
    let end = GLib.get_monotonic_time() + 3e6;
    while (!done() && GLib.get_monotonic_time() < end)
        ctx.iteration(false);
    eq(!!done(), true, what);
};
let dial = () => {
    let c = new Gio.SocketClient().connect(Gio.UnixSocketAddress.new(path), null);
    let input = new Gio.DataInputStream({ base_stream: c.get_input_stream() });
    let got = [];
    let read = () => input.read_line_async(0, null, (o, r) => {
        let line = null;
        try {
            [line] = o.read_line_finish_utf8(r);
        } catch (e) {}
        got.push(line && JSON.parse(line));
        if (line)
            read();
    });
    read();
    return { got, say: t => c.get_output_stream().write_all(new TextEncoder().encode(t), null), close: () => c.close(null) };
};
let a = dial();
a.say('{"type":"level","level":1}\n');
wait(() => a.got.length === 1, 'an answer');
eq(a.got[0].type, 'error', 'hello comes first');
a.say('{"type":"hello","id":"lara"}\n{"type":"sta');
wait(() => a.got.length === 2, 'told whether it is shown');
eq([a.got[1].shown, log], [false, ['+lara']], 'not shown until it is added');
a.say('te","state":"listening","heard":"héllo"}\n{"type":"level","level":0.5}\n');
wait(() => log.length === 3, 'messages in pieces');
eq(log.slice(1), ['lara:listening:héllo', 0.5], 'state and level arrive');
hub.setShown(['lara']);
hub.act('lara', 'mute');
hub.act('nobody', 'mute');
wait(() => a.got.length === 4, 'shown and action');
eq([a.got[2].shown, a.got[3]], [true, { type: 'action', action: 'mute' }], 'added, then its button');
let b = dial();
b.say('{"type":"hello","id":"lara"}\n');
wait(() => b.got.length === 1 && a.got.at(-1) === null, 'the newer one of the same id counts');
eq([b.got[0].shown, hub.agents.size], [true, 1], 'and is shown');
b.say('x'.repeat(40000));
wait(() => hub.agents.size === 0, 'an endless line ends the connection');
let c = dial();
c.say('{"type":"hello","id":"echo"}\n');
wait(() => hub.agents.has('echo'), 'another agent');
c.close();
wait(() => !hub.agents.has('echo'), 'gone when its program ends');
hub.destroy();
eq(GLib.file_test(path, GLib.FileTest.EXISTS), false, 'the socket is removed');
print(`agents-check: ${n} checks passed`);
imports.system.exit(0);
