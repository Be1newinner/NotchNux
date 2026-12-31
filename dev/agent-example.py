#!/usr/bin/env python3
"""A complete agent for the notch, as a pattern for your own. See docs/agents.md.

Run it, press Add in the notch, then press its button there.
"""
import json
import math
import os
import socket
import sys
import time

PATH = os.environ.get('NOTCHNUX_AGENTS_SOCKET') or os.path.join(os.environ['XDG_RUNTIME_DIR'], 'notchnux-agents.sock')
TALK = {'id': 'talk', 'label': 'Talk to Echo', 'icon': 'audio-input-microphone-symbolic'}
STOP = {'id': 'stop', 'label': 'Stop Echo', 'icon': 'media-playback-stop-symbolic'}

notch = socket.socket(socket.AF_UNIX)
try:
    notch.connect(PATH)
except OSError as e:
    sys.exit(f'The notch is not there ({e}). Is NotchNux running, with "AI agents" on?')
lines = notch.makefile('r')


def send(**message):
    notch.sendall((json.dumps(message) + '\n').encode())


def idle():
    send(type='state', state='idle', hint='Press the microphone', actions=[TALK])


def talk():
    send(type='state', state='listening', heard='is anybody there', actions=[STOP])
    for i in range(30):
        send(type='level', level=abs(math.sin(i / 3)))
        time.sleep(0.1)
    send(type='state', state='thinking', heard='is anybody there', actions=[STOP])
    time.sleep(1.5)
    send(type='state', state='speaking', heard='is anybody there', reply='Is anybody there?', actions=[STOP])
    time.sleep(2)
    idle()


send(type='hello', id='echo', name='Echo', color='#7bd88f')
for line in lines:
    message = json.loads(line)
    print(message)
    if message['type'] == 'shown' and message['shown']:
        idle()
    elif message['type'] == 'action' and message['action'] == 'talk':
        talk()
