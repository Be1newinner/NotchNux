// AI agents (helpers/agents.js) on screen: a card per added agent in the Tray
// with what it is doing, what was said and its own buttons, and in the pill a
// dot that opens up into "Listening" with your voice while the agent is busy.
//
// An added agent is a Tray section called "agent:<id>", so the Tray's edit
// mode adds, moves and removes it like any other.

import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { ACTIVE_STATES, AgentHub } from '../helpers/agents.js';
import { agentOfSection, agentSection } from '../helpers/config.js';
import { addPressFeedback } from '../helpers/motion.js';
import { inkHex, isLight, tone } from '../helpers/theme.js';
import { accentHex } from '../helpers/widgets.js';

const MIC_OFF = 'microphone-disabled-symbolic';
const GREY = '#8e8e93';
const RED = '#ff453a';
// How far each of the pill's bars follows the voice.
const BARS = [0.6, 1, 0.8, 0.5];

function lbl(text, styleClass, props = {}) {
    let l = new St.Label({ text, style_class: styleClass, y_align: Clutter.ActorAlign.CENTER, ...props });
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return l;
}

const animated = () => St.Settings.get().enable_animations;

function colorOf(agent) {
    if (!agent || agent.state === 'muted' || agent.state === 'paused')
        return GREY;
    return agent.state === 'error' ? RED : agent.color;
}

// The agent as a round badge: a ring grows with the voice, and it breathes
// while the agent thinks.
function makeOrb(size) {
    let actor = new St.Widget({ layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER, width: size, height: size });
    let ring = new St.Widget({ x_expand: true, y_expand: true, opacity: 0 });
    ring.set_pivot_point(0.5, 0.5);
    let icon = new St.Icon({ icon_size: Math.round(size * 0.5), x_expand: true, y_expand: true,
        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER });
    let disc = new St.Widget({ layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true });
    disc.add_child(icon);
    actor.add_child(ring);
    actor.add_child(disc);
    let breathing = false;
    return {
        actor,
        update(agent) {
            let color = colorOf(agent);
            let round = `border-radius: ${size}px; background-color:`;
            ring.set_style(`${round} ${color};`);
            disc.set_style(`${round} ${color}; color: #0b0b0e;`);
            icon.icon_name = agent?.state === 'muted' ? MIC_OFF : agent?.icon ?? 'audio-input-microphone-symbolic';
            this.setLevel(0);
            let breathe = ['thinking', 'working'].includes(agent?.state) && animated();
            if (breathe === breathing)
                return;
            breathing = breathe;
            disc.remove_all_transitions();
            disc.opacity = 255;
            if (breathe)
                disc.ease({ opacity: 110, duration: 700, mode: Clutter.AnimationMode.EASE_IN_OUT_SINE, repeatCount: -1, autoReverse: true });
        },
        setLevel(level) {
            let to = { opacity: level > 0.02 ? 90 : 0, scale_x: 1 + level * 0.55, scale_y: 1 + level * 0.55 };
            ring.remove_all_transitions();
            if (animated())
                ring.ease({ ...to, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
            else
                Object.assign(ring, to);
        },
    };
}

const AgentFeatures = {
    _initAgents() {
        this._agentCards = new Map();
        this._buildPillAgent();
        this._agents = new AgentHub({
            onJoined: agent => this._onAgentJoined(agent),
            onLeft: agent => this._onAgentLeft(agent),
            onChanged: agent => this._onAgentChanged(agent),
            onLevel: agent => this._onAgentLevel(agent),
        });
        this._syncAgents();
    },

    _destroyAgents() {
        this._agents?.destroy();
        this._agents = null;
        this._agentCards?.clear();
    },

    // The feature switch or the user's choice of agents changed.
    _syncAgents() {
        if (!this._agents)
            return;
        this._agents.setShown(this._addedAgents());
        if (this._config.isFeatureEnabled('aiAgents'))
            this._agents.start();
        else
            this._agents.stop();
        this._syncPillAgent();
    },

    _addedAgents() {
        return this._config.traySections.map(agentOfSection).filter(Boolean);
    },

    // Every agent that ever connected, as sections for the Tray's edit mode.
    _agentSectionDefs() {
        if (!this._config.isFeatureEnabled('aiAgents'))
            return [];
        return Object.entries(this._config.knownAgents).map(([id, name]) =>
            ({ id: agentSection(id), label: name, icon: 'audio-input-microphone-symbolic' }));
    },

    _onAgentJoined(agent) {
        let known = this._config.knownAgents[agent.id];
        if (known !== agent.name)
            this._writeConfig(c => c.setKnownAgent(agent.id, agent.name));
        // The first time it is ever seen: offer it, once.
        if (known === undefined && !this._addedAgents().includes(agent.id)) {
            this._pushAlert({ kind: `agent-${agent.id}`, icon: agent.icon, color: agent.color,
                title: agent.name, sub: 'Open the notch to add it', onClick: () => this._openTab('system') });
        }
        this._refreshAgentOffers();
        this._onAgentChanged(agent);
    },

    _onAgentLeft(agent) {
        if (this._destroyed)
            return;
        this._onAgentChanged(agent);
        this._refreshAgentOffers();
    },

    // Connected, but the user hasn't said yes or no yet.
    _agentOffers() {
        let answered = [...this._addedAgents(), ...this._config.declinedAgents];
        return [...this._agents?.agents.values() ?? []].filter(a => !answered.includes(a.id));
    },

    // Draws the Tray again when the offers in it are no longer the right ones.
    _refreshAgentOffers() {
        let ids = this._agentOffers().map(a => a.id).join();
        if (ids === (this._agentOffersDrawn ?? '') || this._trayEdit)
            return;
        if (this._invalidateTab('system'))
            this._renderActiveTab();
    },

    _answerAgentOffer(id, add) {
        if (add)
            this._saveTraySections([agentSection(id), ...this._config.traySections.filter(s => s !== agentSection(id))]);
        else
            this._writeConfig(c => c.setAgentDeclined(id, true));
        this._renderActiveTab();
    },

    // On top of the Tray, which is what the notch opens on.
    _buildAgentOffers() {
        let offers = this._agentOffers();
        this._agentOffersDrawn = offers.map(a => a.id).join();
        return offers.map(agent => {
            let row = new St.BoxLayout({ style_class: 'nn-cc-card nn-agent nn-agent-row', x_expand: true });
            let orb = makeOrb(34);
            orb.update(agent);
            row.add_child(orb.actor);
            let col = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
            col.add_child(lbl(agent.name, 'nn-cc-name'));
            col.add_child(lbl('Show it in the notch?', 'nn-agent-state'));
            row.add_child(col);
            for (let [text, add] of [['Not now', false], ['Add', true]]) {
                let btn = new St.Button({ style_class: 'nook-chip', label: text, can_focus: true, y_align: Clutter.ActorAlign.CENTER,
                    accessible_name: `${text}: ${agent.name}`, style: add ? `background-color: ${accentHex()}; color: #000;` : null });
                btn.connect('clicked', () => this._answerAgentOffer(agent.id, add));
                addPressFeedback(btn);
                row.add_child(btn);
            }
            return row;
        });
    },

    _onAgentChanged(agent) {
        if (this._destroyed)
            return;
        this._syncPillAgent();
        this._agentCards.get(agent.id)?.update(true);
    },

    _onAgentLevel(agent) {
        if (this._destroyed)
            return;
        if (this.isExpanded)
            this._agentCards.get(agent.id)?.setLevel(agent.level);
        else if (this._pillAgent === agent)
            this._setPillAgentLevel(agent.level);
    },

    // ------------------------------------------------------------ the pill

    _buildPillAgent() {
        this._pillAgent = null;
        this._pillAgentBox = new St.BoxLayout({ style_class: 'nn-pill-agent', y_align: Clutter.ActorAlign.CENTER, visible: false });
        this._pillAgentOrb = makeOrb(16);
        this._pillAgentBox.add_child(this._pillAgentOrb.actor);
        this._pillAgentLabel = lbl('', 'nn-pill-agent-label');
        this._pillAgentLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        this._pillAgentBox.add_child(this._pillAgentLabel);
        this._pillAgentBars = new St.BoxLayout({ style_class: 'nn-pill-agent-bars', y_align: Clutter.ActorAlign.CENTER });
        for (let i = 0; i < BARS.length; i++) {
            let bar = new St.Widget({ style_class: 'nn-pill-agent-bar' });
            bar.set_pivot_point(0.5, 0.5);
            this._pillAgentBars.add_child(bar);
        }
        this._pillAgentBox.add_child(this._pillAgentBars);
        this._pill.insert_child_at_index(this._pillAgentBox, 0);
    },

    get _agentActive() {
        return !!this._pillAgent && ACTIVE_STATES.includes(this._pillAgent.state);
    },

    // One agent at a time: a busy one before a quiet one, else in Tray order.
    _syncPillAgent() {
        if (!this._pillAgentBox || !this._agents)
            return;
        let agents = this._addedAgents().map(id => this._agents.agents.get(id)).filter(Boolean);
        let agent = agents.find(a => ACTIVE_STATES.includes(a.state)) ?? agents[0] ?? null;
        this._pillAgent = agent;
        let active = this._agentActive;
        let voice = active && ['listening', 'speaking'].includes(agent.state);
        let look = [agent?.id, active && agent.label, voice].join('|');
        this._pillAgentBox.visible = !!agent;
        this._pillAgentLabel.visible = active;
        this._pillAgentBars.visible = voice;
        if (agent) {
            let color = tone(colorOf(agent));
            this._pillAgentOrb.update(agent);
            this._pillAgentLabel.set_text(active ? agent.label : '');
            this._pillAgentLabel.set_style(`color: ${isLight() ? inkHex() : color};`);
            for (let bar of this._pillAgentBars.get_children())
                bar.set_style(`background-color: ${color};`);
            this._setPillAgentLevel(agent.level);
        }
        this._syncPillStats?.();
        if (look !== this._pillAgentLook) {
            this._pillAgentLook = look;
            if (!this.isExpanded)
                this._applyPillWidth();
            this._updateTuck?.();
        }
    },

    _setPillAgentLevel(level) {
        this._pillAgentBars.get_children().forEach((bar, i) => {
            let scale_y = 0.25 + 0.75 * Math.min(1, level * BARS[i] * 1.3);
            bar.remove_all_transitions();
            if (animated())
                bar.ease({ scale_y, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD });
            else
                bar.scale_y = scale_y;
        });
    },

    // The agent's own buttons, for the pill's right-click menu.
    _agentMenuItems() {
        return this._addedAgents().map(id => this._agents?.agents.get(id)).filter(Boolean)
            .flatMap(agent => agent.actions.map(a => ({ label: a.label, icon: a.icon,
                run: () => this._agents?.act(agent.id, a.id) })));
    },

    // ------------------------------------------------------------ the Tray card

    _buildAgentCard(id) {
        if (!this._config.isFeatureEnabled('aiAgents'))
            return null;
        let card = new St.BoxLayout({ style_class: 'nn-cc-card nn-agent', orientation: Clutter.Orientation.VERTICAL, x_expand: true });
        let row = new St.BoxLayout({ style_class: 'nn-agent-row', x_expand: true });
        let orb = makeOrb(34);
        row.add_child(orb.actor);
        let col = new St.BoxLayout({ orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: Clutter.ActorAlign.CENTER });
        let name = lbl('', 'nn-cc-name');
        let state = lbl('', 'nn-agent-state');
        col.add_child(name);
        col.add_child(state);
        row.add_child(col);
        let buttons = new St.BoxLayout({ style_class: 'nn-agent-buttons', y_align: Clutter.ActorAlign.CENTER });
        row.add_child(buttons);
        card.add_child(row);
        let heard = lbl('', 'nn-agent-heard', { x_expand: true });
        let reply = lbl('', 'nn-agent-reply', { x_expand: true });
        card.add_child(heard);
        card.add_child(reply);

        let buttonsKey = null, linesKey = null;
        let update = resize => {
            let agent = this._agents?.agents.get(id);
            orb.update(agent);
            name.set_text(agent?.name ?? this._config.knownAgents[id] ?? id);
            state.set_text(!agent ? 'Not running'
                : agent.state === 'idle' || agent.state === 'muted' ? agent.hint || agent.label
                    : agent.hint ? `${agent.label} · ${agent.hint}` : agent.label);
            state.set_style(agent && ACTIVE_STATES.includes(agent.state) ? `color: ${isLight() ? inkHex() : colorOf(agent)};` : null);
            heard.set_text(agent?.heard ? `You: ${agent.heard}` : '');
            reply.set_text(agent?.reply ?? '');
            heard.visible = !!heard.text;
            reply.visible = !!reply.text;
            let actions = agent?.actions ?? [];
            let key = JSON.stringify(actions);
            if (key !== buttonsKey) {
                buttonsKey = key;
                buttons.destroy_all_children();
                for (let a of actions) {
                    let btn = new St.Button({ style_class: 'nn-cc-circle', can_focus: true, accessible_name: a.label });
                    btn.set_child(new St.Icon({ icon_name: a.icon, icon_size: 15 }));
                    btn.connect('clicked', () => this._agents?.act(id, a.id));
                    addPressFeedback(btn, 0.88);
                    this._attachTrayTooltip(btn, a.label);
                    buttons.add_child(btn);
                }
            }
            let lines = `${heard.visible}${reply.visible}`;
            if (resize && lines !== linesKey && this.isExpanded && this._activeTab === 'system')
                this._resizeToContent();
            linesKey = lines;
        };
        let entry = { update, setLevel: level => orb.setLevel(level) };
        this._agentCards.set(id, entry);
        card.connect('destroy', () => {
            if (this._agentCards.get(id) === entry)
                this._agentCards.delete(id);
        });
        update(false);
        return card;
    },
};

export function installAgents(proto) {
    Object.defineProperties(proto, Object.getOwnPropertyDescriptors(AgentFeatures));
}
