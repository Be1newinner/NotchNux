# Connect an AI agent to the notch

Any program on this computer can show itself in the notch: a voice assistant, a coding agent, a script. It connects to a Unix socket and writes one JSON object per line. No library is needed. [`dev/agent-example.py`](../dev/agent-example.py) is a complete agent.

The socket is `$XDG_RUNTIME_DIR/notchnux-agents.sock`. Only programs of the same user can open it.

The first time an agent connects, the notch says so in an alert, and the Tray asks whether to add it. Later it can be added, moved or removed under *Sections* in the Tray's edit mode. An added agent has a dot in the pill, which opens up while it is busy, and a card in the Tray.

## What the agent sends

**`hello`**, once and first:

```json
{"type": "hello", "id": "lara", "name": "AI Lara", "color": "#8fb8f6", "icon": "audio-input-microphone-symbolic"}
```

`id` is a-z, 0-9 and `-`, at most 32 characters, and must stay the same: the user's choice is saved under it. `color` and `icon` (a symbolic icon name) are optional. When a second program says hello with the same id, the first is disconnected.

**`state`**, whenever something changes:

```json
{"type": "state", "state": "listening", "label": "Listening", "hint": "", "heard": "what time is it", "reply": "",
 "actions": [{"id": "mute", "label": "Mute Lara", "icon": "microphone-disabled-symbolic"}]}
```

| Field | Meaning |
|---|---|
| `state` | `idle`, `listening`, `thinking`, `working`, `speaking`, `paused`, `muted` or `error`. In `idle` and `muted` the pill shows only the dot. |
| `label` | Your own word for the state, up to 24 characters |
| `hint` | More about it, such as "Say Hey Lara" |
| `heard` | What the user said |
| `reply` | What the agent is saying |
| `actions` | Up to 4 buttons, on the card and in the pill's right-click menu |

Each `state` replaces the one before: a field you leave out is empty.

**`level`**, how loud the voice is from 0 to 1, about 10 times a second while listening or speaking. Every `state` sets it back to 0.

```json
{"type": "level", "level": 0.4}
```

## What the notch sends

| Message | Meaning |
|---|---|
| `{"type": "shown", "shown": true, "protocol": 1}` | Whether the user has added this agent. Sent after `hello` and when it changes. While it is `false`, send nothing more: nobody sees it. |
| `{"type": "action", "action": "mute"}` | The user pressed the button with this id |
| `{"type": "error", "message": "…"}` | Your last message was not understood |

Ignore types you don't know. When the connection closes, for example because the notch restarted or the screen was locked, connect again after a few seconds, say hello, and send your state once `shown` is `true`. When your program ends, the notch removes it by itself.

What an agent sends is kept in memory only. The notch saves just its id and name.
