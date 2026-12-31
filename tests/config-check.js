// Run: gjs -m tests/config-check.js  (exit 1 on the first failure)
// Header shortcut limit in helpers/config.js. Read-only: never saves.
import { ConfigStore, TAB_DEFS, clampPinnedMax } from '../src/helpers/config.js';

let n = 0;
function ok(cond, what) {
    n++;
    if (!cond) {
        printerr(`FAIL: ${what}`);
        imports.system.exit(1);
    }
}
const eq = (a, b, what) => ok(JSON.stringify(a) === JSON.stringify(b), `${what}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
const cfg = obj => new ConfigStore({ contents: new TextEncoder().encode(JSON.stringify(obj)) });

eq([cfg({}).pinnedMax, cfg({ pinnedMax: 0 }).pinnedMax, cfg({ pinnedMax: 99 }).pinnedMax, cfg({ pinnedMax: null }).pinnedMax,
    cfg({ pinnedMax: '3' }).pinnedMax, cfg({ pinnedMax: 'x' }).pinnedMax, cfg({ pinnedMax: 6.6 }).pinnedMax],
[5, 1, 8, 5, 3, 5, 7], 'shortcut limit: default 5, clamped to 1–8');
eq([clampPinnedMax(undefined), clampPinnedMax(''), clampPinnedMax(true), clampPinnedMax(8)], [5, 5, 5, 8], 'clamp edge cases');
const eight = TAB_DEFS.map(t => t.id).filter(id => id !== 'home').slice(0, 8);
ok(eight.length === 8, 'eight tabs to pin');
eq(cfg({ pinnedTabs: eight, pinnedMax: 3 }).pinnedTabs, eight.slice(0, 3), 'limit 3 shows the first three');
eq(cfg({ pinnedTabs: eight, pinnedMax: 8 }).pinnedTabs, eight, 'limit 8 shows all eight (the stored list kept them)');
eq(cfg({ pinnedTabs: [...eight, 'home', 'nope'] }).pinnedTabs, eight.slice(0, 5), 'home and unknown ids dropped, default limit');
eq(cfg({}).pinnedTabs, ['media', 'tasks', 'calendar', 'weather', 'system'], 'default shortcuts unchanged');

eq(cfg({}).trayTiles, ['night', 'dark', 'shot', 'lock'], 'default Tray buttons, without Silence');
eq(cfg({ trayTiles: ['lock', 'nope', 'lock', 'dnd'] }).trayTiles, ['lock', 'dnd'], 'Tray buttons: order kept, unknown and repeated ids dropped');
eq([cfg({ trayTiles: [] }).trayTiles, cfg({ trayTiles: 'x' }).trayTiles.length], [[], 4], 'no Tray buttons is a choice; a broken list is not');
eq([cfg({}).traySections.length, cfg({ traySections: ['volume', 'conn'] }).traySections], [7, ['volume', 'conn']], 'Tray sections');
eq([cfg({}).trayShortcuts.length, cfg({ trayShortcuts: ['air', 'x', 'files'] }).trayShortcuts], [5, ['air', 'files']], 'Tray shortcuts');

eq([cfg({}).nightKept, cfg({ nightKept: { from: 20 } }).nightKept, cfg({ nightKept: { auto: false, from: 20, to: 6, start: 15, begins: 20 } }).nightKept.from], [null, null, 20], 'kept Night Light schedule: whole or nothing');

eq(cfg({ traySections: ['agent:lara', 'conn', 'agent:Bad id', 'agent:lara'] }).traySections, ['agent:lara', 'conn'], 'an added AI agent is a Tray section');
eq([cfg({}).knownAgents, cfg({ knownAgents: { lara: 'AI Lara', 'x y': 'no', z: 3 } }).knownAgents], [{}, { lara: 'AI Lara' }], 'known agents');

eq([cfg({}).declinedAgents, cfg({ declinedAgents: ['lara', 'B d', 4] }).declinedAgents], [[], ['lara']], 'declined agents');

eq([undefined, 0, 3, -1, 'x', 0.25].map(pillPosition => cfg({ pillPosition }).pillPosition), [0.5, 0, 1, 0, 0.5, 0.25], 'place of the notch');

print(`config-check: ${n} checks passed`);
