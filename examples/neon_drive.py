#!/usr/bin/env python3
"""Compose "Neon Drive", a synthwave test track, through the DAW's agent tools.

Everything here goes through the same `apply` tool any agent would use:
    python3 examples/neon_drive.py [--url http://127.0.0.1:7890] [--project projects/neon-drive]
The server must be running (`daw serve --project projects/neon-drive`).
"""
import json
import subprocess
import sys

args = sys.argv[1:]
opt = lambda name, default: args[args.index(name) + 1] if name in args else default
URL = opt("--url", "http://127.0.0.1:7890")
PROJECT = opt("--project", "projects/neon-drive")
DAW = opt("--daw", "./target/release/daw")


def call(tool, payload=None):
    r = subprocess.run([DAW, "call", tool, "-", "--url", URL, "--project", PROJECT, "--actor", "claude"],
                       input=json.dumps(payload or {}), capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"{tool} failed: {r.stderr.strip()}")
    return r.stdout.strip()


def apply(label, commands):
    print(f"[{label}]", call("apply", {"label": label, "commands": commands}).splitlines()[0])


BEAT = 960
SIXTEENTH = 240


def pos(bar, beat=1.0):
    """Position inside a clip as bar.beat.tick (1-based)."""
    whole = int(beat)
    return f"{bar}.{whole}.{round((beat - whole) * BEAT)}"


def note(pitch, bar, beat, beats, vel=100):
    return f"{pitch} {pos(bar, beat)} t{round(beats * BEAT)} v{vel}"


# ---------------------------------------------------------------- harmony
CHORDS = {
    "Am": {"bass": "A1", "pad": ["A3", "C4", "E4"], "arp": ["A3", "C4", "E4", "A4"], "stab": ["A4", "C5", "E5"]},
    "F": {"bass": "F1", "pad": ["F3", "A3", "C4"], "arp": ["F3", "A3", "C4", "F4"], "stab": ["F4", "A4", "C5"]},
    "C": {"bass": "C2", "pad": ["G3", "C4", "E4"], "arp": ["C4", "E4", "G4", "C5"], "stab": ["G4", "C5", "E5"]},
    "G": {"bass": "G1", "pad": ["G3", "B3", "D4"], "arp": ["G3", "B3", "D4", "G4"], "stab": ["G4", "B4", "D5"]},
    "Em": {"bass": "E1", "pad": ["G3", "B3", "E4"], "arp": ["E3", "G3", "B3", "E4"], "stab": ["G4", "B4", "E5"]},
    "Fmaj7": {"bass": "F1", "pad": ["F3", "A3", "C4", "E4"], "arp": ["F3", "A3", "C4", "E4"], "stab": ["A4", "C5", "E5"]},
}
VERSE = ["Am", "F", "C", "G"]
CHORUS = ["Fmaj7", "G", "Am", "C", "Fmaj7", "G", "Am", "Am"]
BREAK = ["F", "G", "Am", "Em"]


def octave_up(p):
    return p[:-1] + str(int(p[-1]) + 1)


def bass_line(chords, drive=False):
    """Rolling eighths on the root with an octave pop; the chorus adds a walk-up."""
    out = []
    for i, ch in enumerate(chords, 1):
        root = CHORDS[ch]["bass"]
        for k in range(8):
            pitch = octave_up(root) if k in ((2, 6) if not drive else (2, 5, 7)) else root
            out.append(note(pitch, i, 1 + k * 0.5, 0.42, 112 if k % 2 == 0 else 92))
    return "; ".join(out)


def pad_chords(chords):
    return "; ".join(note("+".join(CHORDS[ch]["pad"]), i, 1, 4.0, 84) for i, ch in enumerate(chords, 1))


def arp_line(chords):
    order = [0, 1, 2, 3, 2, 1, 2, 3, 0, 1, 2, 3, 2, 1, 2, 3]
    out = []
    for i, ch in enumerate(chords, 1):
        tones = CHORDS[ch]["arp"]
        for k, idx in enumerate(order):
            out.append(note(tones[idx], i, 1 + k * 0.25, 0.2, 108 if k % 4 == 0 else 84))
    return "; ".join(out)


def stabs(chords):
    out = []
    for i, ch in enumerate(chords, 1):
        chord = "+".join(CHORDS[ch]["stab"])
        out.append(note(chord, i, 1, 0.5, 110))
        out.append(note(chord, i, 2.5, 0.35, 96))
        if i % 2 == 0:
            out.append(note(chord, i, 4, 0.35, 90))
    return "; ".join(out)


LEAD = [  # (pitch, bar, beat, beats)
    ("C5", 1, 1, 1.5), ("A4", 1, 2.5, 0.5), ("C5", 1, 3, 1), ("D5", 1, 4, 1),
    ("D5", 2, 1, 1.5), ("B4", 2, 2.5, 0.5), ("D5", 2, 3, 1), ("E5", 2, 4, 1),
    ("E5", 3, 1, 2), ("C5", 3, 3, 0.5), ("D5", 3, 3.5, 0.5), ("E5", 3, 4, 1),
    ("G5", 4, 1, 1.5), ("E5", 4, 2.5, 1.5), ("D5", 4, 4, 0.5), ("C5", 4, 4.5, 0.5),
    ("A4", 5, 1, 1.5), ("C5", 5, 2.5, 0.5), ("F5", 5, 3, 1.5), ("E5", 5, 4.5, 0.5),
    ("D5", 6, 1, 1.5), ("B4", 6, 2.5, 0.5), ("G5", 6, 3, 1.5), ("E5", 6, 4.5, 0.5),
    ("E5", 7, 1, 3), ("C5", 7, 4, 0.5), ("B4", 7, 4.5, 0.5),
    ("A4", 8, 1, 3.5),
]
LEAD_HIGH = [(p, b, t, d) for (p, b, t, d) in LEAD[:-1]] + [("A5", 8, 1, 3.5)]
BELL = [("A5", 1, 1, 2), ("C6", 1, 3, 2), ("B5", 2, 1, 2), ("D6", 2, 3, 2), ("C6", 3, 1, 2), ("E6", 3, 3, 2), ("B5", 4, 1, 2), ("G5", 4, 3, 2)]
melody = lambda notes, vel=104: "; ".join(note(p, b, t, d, vel) for p, b, t, d in notes)

FILL = {"step": "1/16", "tomhi": "........xx......", "tommid": "..........xx.x..", "tomlo": "............x.xx", "snare": "....x..........."}

# ---------------------------------------------------------------- 1. session
apply("new session: Neon Drive", [
    {"cmd": "set_project", "name": "Neon Drive", "tempo": 104, "length": "72b"},
    {"cmd": "add_track", "name": "Kick", "instrument": "drums", "preset": "eighties", "volume_db": -5, "color": "#ff5fa2",
     "params": {"kick_tune": 49, "kick_decay": 0.32, "kick_punch": 0.75}},
    {"cmd": "add_track", "name": "Snare", "instrument": "drums", "preset": "eighties", "volume_db": -8, "color": "#ffb347",
     "params": {"snare_decay": 0.26, "snare_noise": 0.75, "snare_tune": 1.08, "clap_level": 0.5, "tom_decay": 0.5}},
    {"cmd": "add_track", "name": "Hats", "instrument": "drums", "preset": "tight", "volume_db": -17, "pan": 0.12, "color": "#ffe66d",
     "params": {"cymbal_level": 0.7}},
    {"cmd": "add_track", "name": "Bass", "preset": "saw_bass", "volume_db": -9, "color": "#5fd4ff",
     "params": {"cutoff": 360, "env_amount": 40, "f_decay": 0.2, "sub_level": 0.55, "release": 0.06}},
    {"cmd": "add_track", "name": "Pad", "preset": "analog_pad", "volume_db": -15, "color": "#9d7bff",
     "params": {"cutoff": 1500, "attack": 0.35, "release": 1.6}},
    {"cmd": "add_track", "name": "Arp", "preset": "arp", "volume_db": -17, "pan": -0.15, "color": "#5fffb0"},
    {"cmd": "add_track", "name": "Lead", "preset": "supersaw_lead", "volume_db": -13, "color": "#ff6b6b",
     "params": {"cutoff": 4200, "glide": 0.04, "release": 0.3}},
    {"cmd": "add_track", "name": "Brass", "preset": "brass", "volume_db": -17, "pan": 0.18, "color": "#c77dff"},
    {"cmd": "add_track", "name": "Bell", "preset": "bell", "volume_db": -17, "pan": -0.1, "color": "#4ecdc4"},
    {"cmd": "add_track", "name": "Space", "kind": "bus", "volume_db": -7, "color": "#7bd389"},
])

# ---------------------------------------------------------------- 2. effects and routing
apply("effects and routing", [
    # one big hall on a send bus, low-cut so it does not muddy the bass
    {"cmd": "add_device", "track": "space", "kind": "reverb", "preset": "hall", "params": {"mix": 1.0, "decay": 3.6, "low_cut": 320, "damping": 0.5}},
    # the eighties snare: short bright plate printed on the track, then squashed
    {"cmd": "add_device", "track": "snare", "kind": "reverb", "preset": "plate", "params": {"mix": 0.32, "decay": 1.1, "size": 0.6, "low_cut": 300}},
    {"cmd": "add_device", "track": "snare", "kind": "compressor", "params": {"threshold": -20, "ratio": 4, "attack": 6, "release": 90, "makeup": 3}},
    {"cmd": "add_device", "track": "kick", "kind": "eq", "params": {"low_freq": 70, "low_gain": 2.5, "mid1_freq": 320, "mid1_gain": -3.5, "mid1_q": 1.2}},
    {"cmd": "add_device", "track": "hats", "kind": "eq", "params": {"hp_freq": 600}},
    # bass: mono, a little grit, ducked by the kick
    {"cmd": "add_device", "track": "bass", "kind": "saturator", "params": {"drive": 7, "mode": "tube", "mix": 0.6}},
    {"cmd": "add_device", "track": "bass", "kind": "compressor", "preset": "pump", "sidechain": "kick", "params": {"threshold": -32, "ratio": 5, "release": 140}},
    {"cmd": "add_device", "track": "bass", "kind": "eq", "params": {"hp_freq": 32, "mid2_freq": 1800, "mid2_gain": 2.0}},
    # pad: wide, chorused, pumping against the kick
    {"cmd": "add_device", "track": "pad", "kind": "chorus", "params": {"rate": 0.35, "depth": 0.6, "mix": 0.5}},
    {"cmd": "add_device", "track": "pad", "kind": "eq", "params": {"hp_freq": 180, "high_gain": 2.0}},
    {"cmd": "add_device", "track": "pad", "kind": "compressor", "preset": "pump", "sidechain": "kick", "params": {"threshold": -36, "ratio": 8, "release": 220}},
    {"cmd": "set_send", "track": "pad", "target": "space", "gain_db": -6},
    {"cmd": "add_device", "track": "arp", "kind": "delay", "params": {"sync": "1/8.", "feedback": 0.42, "mix": 0.3, "high_cut": 5000}},
    {"cmd": "add_device", "track": "arp", "kind": "eq", "params": {"hp_freq": 220}},
    {"cmd": "set_send", "track": "arp", "target": "space", "gain_db": -12},
    {"cmd": "add_device", "track": "lead", "kind": "delay", "params": {"sync": "1/4", "feedback": 0.35, "mix": 0.22, "high_cut": 4500}},
    {"cmd": "add_device", "track": "lead", "kind": "eq", "params": {"hp_freq": 250, "mid2_freq": 3000, "mid2_gain": 1.5}},
    {"cmd": "set_send", "track": "lead", "target": "space", "gain_db": -8},
    {"cmd": "add_device", "track": "brass", "kind": "eq", "params": {"hp_freq": 200}},
    {"cmd": "set_send", "track": "brass", "target": "space", "gain_db": -9},
    {"cmd": "add_device", "track": "bell", "kind": "delay", "params": {"sync": "1/8.", "feedback": 0.5, "mix": 0.35}},
    {"cmd": "set_send", "track": "bell", "target": "space", "gain_db": -5},
    {"cmd": "set_send", "track": "snare", "target": "space", "gain_db": -16},
    # master: gentle tone, glue, then the limiter
    {"cmd": "add_device", "track": "master", "kind": "eq", "params": {"hp_freq": 28, "low_freq": 90, "low_gain": 1.0, "high_freq": 9000, "high_gain": 1.5}},
    {"cmd": "add_device", "track": "master", "kind": "compressor", "preset": "glue"},
    {"cmd": "add_device", "track": "master", "kind": "limiter", "params": {"gain": 3.0, "ceiling": -1.0, "release": 120}},
])

# ---------------------------------------------------------------- 3. arrangement
#  1-8 intro | 9-24 verse | 25-40 chorus | 41-48 break | 49-64 chorus 2 | 65-72 outro
KICK_VERSE = {"kick": "x.......x..x...."}
KICK_CHORUS = {"kick": "x...x...x...x..."}
SNARE = {"snare": "....X.......X..."}
SNARE_CLAP = {"snare": "....X.......X...", "clap": "....x.......x..."}
HATS_VERSE = {"hat": "x.o.x.o.x.o.x.o."}
HATS_CHORUS = {"hat": "xoxoxoXoxoxoxoX.", "ohat": "..............x."}

apply("drums", [
    {"cmd": "add_clip", "track": "kick", "name": "intro pulse", "start": "5", "length": "4b", "loop": "1b", "pattern": {"kick": "x.......x......."}},
    {"cmd": "add_clip", "track": "kick", "name": "verse", "start": "9", "length": "16b", "loop": "1b", "pattern": KICK_VERSE},
    {"cmd": "add_clip", "track": "kick", "name": "chorus", "start": "25", "length": "16b", "loop": "1b", "pattern": KICK_CHORUS},
    {"cmd": "add_clip", "track": "kick", "name": "chorus 2", "start": "49", "length": "16b", "loop": "1b", "pattern": KICK_CHORUS},
    {"cmd": "add_clip", "track": "kick", "name": "outro", "start": "65", "length": "4b", "loop": "1b", "pattern": KICK_VERSE},
    {"cmd": "add_clip", "track": "snare", "name": "verse", "start": "9", "length": "15b", "loop": "1b", "pattern": SNARE},
    {"cmd": "add_clip", "track": "snare", "name": "chorus", "start": "25", "length": "15b", "loop": "1b", "pattern": SNARE_CLAP},
    {"cmd": "add_clip", "track": "snare", "name": "chorus 2", "start": "49", "length": "15b", "loop": "1b", "pattern": SNARE_CLAP},
    {"cmd": "add_clip", "track": "snare", "name": "outro", "start": "65", "length": "4b", "loop": "1b", "pattern": SNARE},
    # tom fills into each new section
    *[{"cmd": "add_clip", "track": "snare", "name": f"fill {bar}", "start": str(bar), "length": "1b", "pattern": FILL} for bar in (8, 24, 40, 48, 64)],
    {"cmd": "add_clip", "track": "hats", "name": "verse", "start": "9", "length": "16b", "loop": "1b", "pattern": HATS_VERSE},
    {"cmd": "add_clip", "track": "hats", "name": "chorus", "start": "25", "length": "16b", "loop": "1b", "pattern": HATS_CHORUS},
    {"cmd": "add_clip", "track": "hats", "name": "break", "start": "41", "length": "8b", "loop": "1b", "pattern": {"hat": "x...x...x...x..."}},
    {"cmd": "add_clip", "track": "hats", "name": "chorus 2", "start": "49", "length": "16b", "loop": "1b", "pattern": HATS_CHORUS},
    {"cmd": "add_clip", "track": "hats", "name": "outro", "start": "65", "length": "4b", "loop": "1b", "pattern": HATS_VERSE},
    # a crash on every section downbeat
    *[{"cmd": "add_clip", "track": "hats", "name": f"crash {bar}", "start": str(bar), "length": "1b", "notes": "crash 1.1.0 1b v110"} for bar in (9, 25, 41, 49, 65)],
])

apply("bass, pad and arp", [
    {"cmd": "add_clip", "track": "bass", "name": "verse", "start": "9", "length": "16b", "loop": "4b", "notes": bass_line(VERSE)},
    {"cmd": "add_clip", "track": "bass", "name": "chorus", "start": "25", "length": "16b", "loop": "8b", "notes": bass_line(CHORUS, drive=True)},
    {"cmd": "add_clip", "track": "bass", "name": "chorus 2", "start": "49", "length": "16b", "loop": "8b", "notes": bass_line(CHORUS, drive=True)},
    {"cmd": "add_clip", "track": "bass", "name": "outro", "start": "65", "length": "4b", "notes": bass_line(VERSE)},
    {"cmd": "add_clip", "track": "pad", "name": "intro", "start": "1", "length": "8b", "loop": "4b", "notes": pad_chords(VERSE)},
    {"cmd": "add_clip", "track": "pad", "name": "verse", "start": "9", "length": "16b", "loop": "4b", "notes": pad_chords(VERSE)},
    {"cmd": "add_clip", "track": "pad", "name": "chorus", "start": "25", "length": "16b", "loop": "8b", "notes": pad_chords(CHORUS)},
    {"cmd": "add_clip", "track": "pad", "name": "break", "start": "41", "length": "8b", "loop": "4b", "notes": pad_chords(BREAK)},
    {"cmd": "add_clip", "track": "pad", "name": "chorus 2", "start": "49", "length": "16b", "loop": "8b", "notes": pad_chords(CHORUS)},
    {"cmd": "add_clip", "track": "pad", "name": "outro", "start": "65", "length": "8b", "loop": "4b", "notes": pad_chords(VERSE)},
    {"cmd": "add_clip", "track": "arp", "name": "intro", "start": "1", "length": "8b", "loop": "4b", "notes": arp_line(VERSE)},
    {"cmd": "add_clip", "track": "arp", "name": "verse", "start": "9", "length": "16b", "loop": "4b", "notes": arp_line(VERSE)},
    {"cmd": "add_clip", "track": "arp", "name": "chorus", "start": "25", "length": "16b", "loop": "8b", "notes": arp_line(CHORUS)},
    {"cmd": "add_clip", "track": "arp", "name": "chorus 2", "start": "49", "length": "16b", "loop": "8b", "notes": arp_line(CHORUS)},
    {"cmd": "add_clip", "track": "arp", "name": "outro", "start": "65", "length": "8b", "loop": "4b", "notes": arp_line(VERSE)},
])

apply("lead, brass and bell", [
    {"cmd": "add_clip", "track": "lead", "name": "hook", "start": "25", "length": "16b", "loop": "8b", "notes": melody(LEAD)},
    {"cmd": "add_clip", "track": "lead", "name": "hook 2", "start": "49", "length": "8b", "notes": melody(LEAD)},
    {"cmd": "add_clip", "track": "lead", "name": "hook 2 lift", "start": "57", "length": "8b", "notes": melody(LEAD_HIGH, 112)},
    {"cmd": "add_clip", "track": "brass", "name": "stabs", "start": "33", "length": "8b", "notes": stabs(CHORUS)},
    {"cmd": "add_clip", "track": "brass", "name": "stabs 2", "start": "49", "length": "16b", "loop": "8b", "notes": stabs(CHORUS)},
    {"cmd": "add_clip", "track": "bell", "name": "verse answer", "start": "17", "length": "8b", "loop": "4b", "notes": melody(BELL, 80)},
    {"cmd": "add_clip", "track": "bell", "name": "break", "start": "41", "length": "8b", "loop": "4b", "notes": melody(BELL, 100)},
])

# ---------------------------------------------------------------- 4. movement
apply("automation: filter rises and the fade", [
    # the arp opens up through the intro and closes again for the outro
    {"cmd": "set_automation", "track": "arp", "target": "arp/synth:cutoff", "points": [["1", 260], ["9", 1500], ["25", 2400], ["41", 900], ["49", 2600], ["65", 2000], ["73", 300]]},
    # pad swells into each chorus
    {"cmd": "set_automation", "track": "pad", "target": "pad/synth:cutoff", "points": [["1", 600], ["9", 1300], ["21", 1300], ["25", 2600], ["41", 1200], ["47", 1500], ["49", 2800], ["65", 1500], ["73", 500]]},
    # the bass filter opens in the choruses
    {"cmd": "set_automation", "track": "bass", "target": "bass/synth:cutoff", "points": [["9", 320], ["24", 360], ["25", 520], ["41", 520], ["49", 560], ["65", 360]]},
    {"cmd": "set_automation", "track": "master", "target": "volume", "points": [["1", 0], ["69", 0], ["73", -30]]},
])

# ---------------------------------------------------------------- 5. mix, guided by analyze
# The first pass measured -15.3 LUFS with the kick alone as loud as the whole mix and little
# above 2 kHz. Per-track `analyze` calls led to these moves; the break was then louder than
# the chorus, so the pad and bell drop there.
apply("rebalance: tame kick, lift synths and hats", [
    {"cmd": "set_track", "track": "kick", "volume_db": -9},
    {"cmd": "set_track", "track": "snare", "volume_db": -10},
    {"cmd": "set_track", "track": "hats", "volume_db": -9},
    {"cmd": "set_track", "track": "bass", "volume_db": -6},
    {"cmd": "set_track", "track": "pad", "volume_db": -9},
    {"cmd": "set_track", "track": "arp", "volume_db": -10},
    {"cmd": "set_track", "track": "lead", "volume_db": -10.5},
    {"cmd": "set_track", "track": "brass", "volume_db": -13},
    {"cmd": "set_track", "track": "bell", "volume_db": -15},
    {"cmd": "set_track", "track": "space", "volume_db": -5},
    {"cmd": "set_device", "device": "pad/eq", "params": {"high_gain": 4, "high_freq": 6000}},
    {"cmd": "set_device", "device": "lead/eq", "params": {"high_gain": 3, "high_freq": 7000}},
    {"cmd": "set_device", "device": "arp/eq", "params": {"high_gain": 3}},
    {"cmd": "set_device", "device": "snare/compressor", "params": {"threshold": -26, "ratio": 6, "attack": 3}},
    {"cmd": "set_device", "device": "master/limiter", "params": {"gain": 6}},
    {"cmd": "set_automation", "track": "pad", "target": "volume", "points": [["1", -9], ["40.4.0", -9], ["41", -13], ["48", -12], ["49", -9], ["73", -9]]},
])

print()
print(call("get_project"))
print()
print(call("render", {"name": "neon-drive"}))
