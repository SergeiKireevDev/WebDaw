#!/usr/bin/env python3
"""Rebuild the instrumental of "Universal High Income" (a 124 BPM disco-pop song in G minor)
from an analysis of the original recording: tempo and bar grid, chord progression, bass line,
drum pattern and section layout were measured from separated stems; the sounds are this DAW's
own synths, so this is a re-arrangement by transcription, not a copy of the audio.

    daw serve --project projects/uhi --port 7891
    python3 examples/uhi_cover.py [--url http://127.0.0.1:7891] [--project projects/uhi] [--strings-only]
"""
import json
import subprocess
import sys

args = sys.argv[1:]
opt = lambda name, default: args[args.index(name) + 1] if name in args else default
URL = opt("--url", "http://127.0.0.1:7891")
PROJECT = opt("--project", "projects/uhi")
DAW = opt("--daw", "./target/release/daw")
ZONES = json.load(open(f"{PROJECT}/samples/zones.json"))  # sampled instruments, see samples/SOURCES.md
NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]


def call(tool, payload=None):
    r = subprocess.run([DAW, "call", tool, "-", "--url", URL, "--project", PROJECT, "--actor", "claude"],
                       input=json.dumps(payload or {}), capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"{tool} failed: {r.stderr.strip()}")
    return r.stdout.strip()


def apply(label, commands):
    print(f"[{label}]", call("apply", {"label": label, "commands": commands}).splitlines()[0])


def midi(name):
    return NAMES.index(name[:-1]) + 12 * (int(name[-1]) + 1)


def name(m):
    return NAMES[m % 12] + str(m // 12 - 1)


def n16(pitch, bar, idx, len16, vel=100):
    """A note at 16th `idx` (0..15, may be fractional) of 1-based `bar` inside a clip."""
    ticks = round(idx * 240)
    return f"{pitch} {bar}.{ticks // 960 + 1}.{ticks % 960} t{max(30, round(len16 * 240))} v{vel}"


# ------------------------------------------------------------------ harmony
CH = {
    "Cm": {"root": "C2", "pad": ["C3", "G3", "Bb3", "Eb4"], "gtr": ["G4", "Bb4", "Eb5"]},
    "F": {"root": "F2", "pad": ["F3", "A3", "C4", "Eb4"], "gtr": ["A4", "C5", "Eb5"]},
    "Bb": {"root": "Bb1", "pad": ["Bb2", "F3", "A3", "D4"], "gtr": ["F4", "A4", "D5"]},
    "Eb": {"root": "Eb2", "pad": ["Eb3", "G3", "Bb3", "D4"], "gtr": ["G4", "Bb4", "D5"]},
    "Am": {"root": "A1", "pad": ["A2", "G3", "C4", "Eb4"], "gtr": ["G4", "C5", "Eb5"]},  # Am7b5
    "D": {"root": "D2", "pad": ["D3", "F#3", "A3", "C4"], "gtr": ["F#4", "A4", "C5"]},  # D7
    "Gm": {"root": "G1", "pad": ["G2", "D3", "G3", "Bb3", "D4"], "gtr": ["G4", "Bb4", "D5"]},
}
P8 = ["Cm", "F", "Bb", "Eb", "Am", "D", "Gm", "Gm"]  # the main cycle of fifths
INTRO = ["Cm", "F", "Bb", "Gm", "Cm", "D", "Gm", "Gm"]
GROOVE = ["Cm", "F", "Gm", "Gm", "Cm", "D", "Gm", "Gm"]

# (name, first bar, chords, flavour)
SECTIONS = [
    ("intro", 1, INTRO, "intro"),
    ("groove", 9, GROOVE, "groove"),
    ("verse 1", 17, P8 + P8, "verse1"),
    ("pre-chorus", 33, ["Cm", "F", "Bb", "Eb", "Am", "D"], "pre"),
    ("chorus 1", 39, P8 + P8[:4], "chorus"),
    ("turn 1", 51, ["Am", "D"], "turn"),
    ("verse 2", 53, P8 + P8, "verse2"),
    ("bridge", 69, P8, "bridge"),
    ("chorus 2", 77, P8 + P8[:4], "chorus"),
    ("breakdown", 89, ["Gm", "Cm", "F", "Bb", "Eb", "Cm", "D", "Gm"], "breakdown"),
    ("chorus 3", 97, P8 + P8[:4], "chorus"),
    ("turn 2", 109, ["Am", "D"], "turn"),
    ("outro", 111, P8, "outro"),
]
TOTAL_BARS = 118

# walk-ups into the next chord, as heard in the original bass line: (16th, pitch, length)
APPROACH = {
    ("Cm", "F"): [(13, "Eb2", 2), (15, "E2", 1)],
    ("F", "Bb"): [(13, "C2", 2), (15, "A1", 1)],
    ("F", "Gm"): [(13, "D2", 2), (15, "F1", 1)],
    ("Bb", "Eb"): [(12, "A2", 1), (13, "D2", 3)],
    ("Bb", "Gm"): [(13, "A1", 2), (15, "F#1", 1)],
    ("Eb", "Am"): [(13, "Bb1", 3)],
    ("Eb", "Cm"): [(13, "Bb1", 2), (15, "B1", 1)],
    ("Am", "D"): [(13, "C2", 1), (14, "C#2", 2)],
    ("D", "Gm"): [(12, "Eb2", 1), (14, "F1", 1), (15, "F#1", 1)],
    ("Gm", "Gm"): [(12, "E2", 1), (13, "F1", 2), (15, "F#1", 1)],
    ("Gm", "Cm"): [(13, "Bb1", 2), (15, "B1", 1)],
    ("D", "Cm"): [(13, "A1", 1), (14, "Bb1", 1), (15, "B1", 1)],
    ("Eb", "Eb"): [(13, "Bb1", 3)],
}


def bass_bar(bar, chord, nxt, busy=True):
    r = midi(CH[chord]["root"])
    out = [n16(name(r), bar, 0, 4.5, 108)]
    if chord == "F":  # the original drops an octave here instead of the chromatic pickup
        out += [n16("F1", bar, 5, 2, 88), n16("F2", bar, 7, 2.6, 100), n16("F2", bar, 10, 2.5, 92)]
    else:
        out += [n16(name(r - 2), bar, 5, 1, 82), n16(name(r - 1), bar, 6, 1, 88), n16(name(r), bar, 7, 2.6, 102)]
        out.append(n16(name(r + 12), bar, 10, 2, 96) if busy else n16(name(r), bar, 10, 2.5, 90))
    for idx, p, ln in APPROACH.get((chord, nxt), [(13, name(r), 3)]):
        out.append(n16(p, bar, idx, ln, 90))
    return out


def drum_bars(kind, bar, last=False):
    """Kick, snare/clap and hat notes for one bar. Returns (kick, snare, hats)."""
    k, s, h = [], [], []
    if kind in ("full", "chorus"):
        k = [n16("kick", bar, i, 1, 118 if i % 8 == 0 else 112) for i in (0, 4, 8, 12)]
        s = [n16("clap", bar, i, 1, 104) for i in (4, 12)] + [n16("snare", bar, i, 1, 96) for i in (4, 12)]
        for i in range(0, 16, 2):
            h.append(n16("ohat", bar, i, 1.6, 84) if i % 4 == 2 else n16("hat", bar, i, 1, 72))
        if kind == "chorus":
            h += [n16("hat", bar, i, 1, 40) for i in (1, 3, 5, 7, 9, 11, 13, 15)]
        if last:  # a short fill into the next section
            s += [n16("snare", bar, i, 1, v) for i, v in ((13, 70), (14, 86), (15, 100))]
    elif kind == "rim":
        s = [n16("rim", bar, i, 1, 58) for i in (4, 12)]
    elif kind == "claps":
        s = [n16("clap", bar, i, 1, 46) for i in (4, 12)]
        h = []
    elif kind == "half":  # kick on 2 and 4 only, as in the original bridge
        k = [n16("kick", bar, i, 1, 110) for i in (4, 12)]
        s = [n16("clap", bar, i, 1, 90) for i in (4, 12)]
        h = [n16("hat", bar, i, 1, 60) for i in range(0, 16, 2)]
    elif kind == "pulse":  # kick on 1 and 3
        k = [n16("kick", bar, i, 1, 112) for i in (0, 8)]
        s = [n16("clap", bar, i, 1, 92) for i in (4, 12)]
        h = [n16("hat", bar, i, 1, 58) for i in range(0, 16, 2)]
    elif kind == "build":
        k = [n16("kick", bar, i, 1, 108) for i in (0, 4, 8, 12)]
        s = [n16("snare", bar, i, 1, 58 + 3 * i) for i in range(0, 16)]
    return k, s, h


# Four alternative string lines for the instrumental passages, one track each ("Strings A".."D");
# only STRINGS_ON is unmuted, the others are there to be auditioned. Each line is written per bar
# of the cycle as (16th, pitch or chord, length); "Cm>D" is the Cm bar when it leads into D7.
_RUN = lambda long, run: [(0, long, run[0][0])] + run  # the long note lasts until the run starts
_RIFF = lambda a, b, c, d: [(2, a, 2), (4, b, 2), (6, c, 2), (8, d, 4), (12, c, 2), (14, d, 2)]
_STAB1 = lambda v: [(0, v, 1.2), (3, v, 1.2), (6, v, 4)]
_STAB2 = lambda v: [(2, v, 1.2), (6, v, 3), (12, v, 1.2), (14, v, 1.6)]
STRING_OPTIONS = {
    # A: the guide-tone line of the cycle of fifths, falling one step every two bars
    # (Eb Eb | D D | C C | Bb Bb), with an upper-neighbour turn in each second bar
    "A Guide": {"double": True, "end": ["G5"], "bars": {
        "Cm": [(0, "Eb6", 16)], "F": [(0, "Eb6", 8), (8, "F6", 4), (12, "Eb6", 4)],
        "Bb": [(0, "D6", 16)], "Eb": [(0, "D6", 8), (8, "Eb6", 4), (12, "D6", 4)],
        "Am": [(0, "C6", 16)], "D": [(0, "C6", 8), (8, "D6", 4), (12, "C6", 4)],
        "Gm": [(0, "Bb5", 16)], "Gm2": [(0, "Bb5", 8), (8, "C6", 4), (12, "D6", 4)]}},
    # B: short three-part chord stabs, voice-led so the top falls G F F Eb Eb D D; a two-bar
    # rhythm (on the beat, then pushed) that answers itself
    "B Stabs": {"double": False, "end": ["G4", "Bb4", "D5", "G5"], "bars": {
        "Cm": _STAB1(["Bb4", "Eb5", "G5"]), "F": _STAB2(["A4", "Eb5", "F5"]),
        "Bb": _STAB1(["A4", "D5", "F5"]), "Eb": _STAB2(["G4", "Bb4", "Eb5"]),
        "Am": _STAB1(["G4", "C5", "Eb5"]), "D": _STAB2(["F#4", "C5", "D5"]),
        "Gm": _STAB1(["G4", "Bb4", "D5"]), "Gm2": _STAB2(["G4", "Bb4", "D5"])}},
    # C: an 8th-note riff (up the chord, then a turn) answered by a long note, and the whole
    # two-bar figure repeated a step lower each time, down to the tonic
    "C Riff": {"double": True, "end": ["G5"], "bars": {
        "Cm": _RIFF("G5", "Bb5", "Eb6", "D6"), "F": [(0, "C6", 8), (8, "A5", 4), (12, "C6", 4)],
        "Bb": _RIFF("F5", "A5", "D6", "C6"), "Eb": [(0, "Bb5", 8), (8, "G5", 4), (12, "Bb5", 4)],
        "Am": _RIFF("Eb5", "G5", "C6", "Bb5"), "D": [(0, "A5", 8), (8, "F#5", 4), (12, "A5", 4)],
        "Gm": _RIFF("D5", "G5", "Bb5", "A5"), "Gm2": [(0, "G5", 16)]}},
    # D: long notes with a run up into the next bar, which then steps back down; also a falling
    # two-bar sequence. The run's rhythm changes each time: four 16ths, then an 8th and two
    # 16ths, then three 16ths starting a 16th later (and two 8ths in the short groove passage)
    "D Runs": {"double": True, "end": ["G5"], "bars": {
        "Cm": _RUN("G5", [(12, "A5", 1), (13, "Bb5", 1), (14, "C6", 1), (15, "D6", 1)]),
        "Cm>D": _RUN("G5", [(12, "A5", 2), (14, "Bb5", 2)]),
        "F": [(0, "Eb6", 8), (8, "D6", 4), (12, "C6", 4)],
        "Bb": _RUN("F5", [(12, "A5", 2), (14, "Bb5", 1), (15, "C6", 1)]), "Eb": [(0, "D6", 8), (8, "C6", 4), (12, "Bb5", 4)],
        "Am": _RUN("Eb5", [(13, "G5", 1), (14, "A5", 1), (15, "Bb5", 1)]), "D": [(0, "C6", 8), (8, "Bb5", 4), (12, "A5", 4)],
        "Gm": [(0, "Bb5", 16)], "Gm2": [(0, "A5", 4), (4, "G5", 12)]}},
}
STRINGS_ON = "D Runs"
strings_track = lambda opt: "strings-" + opt.lower().replace(" ", "-")


def strings_bar(opt, bar, chord, second_gm=False, nxt=None):
    o = STRING_OPTIONS[opt]
    key = "Gm2" if chord == "Gm" and second_gm else "Cm>D" if (chord, nxt) == ("Cm", "D") and "Cm>D" in o["bars"] else chord
    out = []
    for idx, p, ln in o["bars"][key]:
        fast = ln <= 4  # short notes are played by the fast-attack sample layer
        gap = 0.3 if ln > 2 else 0.1
        for q in ([p] if isinstance(p, str) else p):
            out.append(n16(q, bar, idx, ln - gap, 114 if fast else 92))
            if o["double"]:
                out.append(n16(name(midi(q) - 12), bar, idx, ln - gap, 110 if fast else 78))
    return out


def strings_end(opt, bar):
    """The held tonic under the guitar's ending."""
    o = STRING_OPTIONS[opt]
    return [n16(p, bar, 0, 14, 88) for p in o["end"]] + ([n16(name(midi(p) - 12), bar, 0, 14, 76) for p in o["end"]] if o["double"] else [])


# The violin samples swell in over 0.1-0.5 s: right for the long notes, too slow for short ones.
# Velocities 110+ switch to copies with the bow-in trimmed off (samples/strings_fast).
STRINGS_ZONES = ([{**z, "vel_lo": 1, "vel_hi": 109} for z in ZONES["strings"]] +
                 [{**z, "path": z["path"].replace("samples/strings/", "samples/strings_fast/"), "vel_lo": 110, "vel_hi": 127} for z in ZONES["strings"]])


def strings_setup(index=None):
    """Commands that create the four string tracks, all but STRINGS_ON muted."""
    out = []
    for i, opt in enumerate(STRING_OPTIONS):
        t = strings_track(opt)
        out += [
            {"cmd": "add_track", "name": f"Strings {opt}", "instrument": "sampler", "zones": STRINGS_ZONES, "volume_db": -20, "pan": -0.05, "color": "#ff6b6b",
             "params": {"attack": 0.04, "release": 0.35}, **({} if index is None else {"index": index + i})},
            {"cmd": "set_track", "track": t, "mute": opt != STRINGS_ON},
            {"cmd": "add_device", "track": t, "kind": "eq", "params": {"hp_freq": 300}},
            {"cmd": "set_send", "track": t, "target": "space", "gain_db": -7},
        ]
    return out


def guitar_bar(bar, chord, style):
    v = CH[chord]["gtr"]
    hits = {"sparse": [(7, 96), (9, 70), (10, 80), (11, 66)], "funk": [(3, 70), (7, 98), (9, 68), (10, 84), (13, 74), (14, 90)]}[style]
    return [n16(p, bar, i, 0.55, vel) for i, vel in hits for p in v]


def keys_bar(bar, chord):
    """Soft electric-piano comp: the chord on 1 and pushed on the 'and' of 2."""
    v = CH[chord]["pad"][1:]
    return [n16(p, bar, 0, 5, 84) for p in v] + [n16(p, bar, 6, 5, 76) for p in v] + [n16(p, bar, 12, 3, 66) for p in v[-2:]]


# ------------------------------------------------------------------ session
# --strings-only: leave the rest of the project (and its mix) alone and rebuild just the string tracks
STRINGS_ONLY = "--strings-only" in args
if STRINGS_ONLY:
    import re
    summary = call("get_project")
    tracks = re.findall(r"^track (\S+)", summary, re.M)
    old = [t for t in tracks if t.startswith("strings")]
    if sorted(old) == sorted(strings_track(opt) for opt in STRING_OPTIONS):
        # the tracks are already there: keep their mutes and faders, replace only the notes
        apply("clear string lines", [{"cmd": "remove_clip", "clip": c} for c in re.findall(r"^\s+clip (strings\S+)", summary, re.M)])
    else:
        apply("string options", [{"cmd": "remove_track", "track": t} for t in old] + strings_setup(tracks.index(old[0]) if old else None))
else:
  apply("session", [
    {"cmd": "set_project", "name": "Universal High Income (instrumental)", "tempo": 124, "length": f"{TOTAL_BARS}b"},
    # drums are one-shot samples chosen by spectral match to the original's hits (samples/SOURCES.md)
    {"cmd": "add_track", "name": "Kick", "instrument": "sampler", "zones": ZONES["kick"], "volume_db": -6, "color": "#ff5fa2",
     "params": {"one_shot": "on"}},
    {"cmd": "add_track", "name": "Snare", "instrument": "sampler", "zones": ZONES["snare"], "volume_db": -6, "color": "#ffb347",
     "params": {"one_shot": "on"}},
    {"cmd": "add_track", "name": "Hats", "instrument": "sampler", "zones": ZONES["hats"], "volume_db": -6, "pan": 0.1, "color": "#ffe66d",
     "params": {"one_shot": "on"}},
    {"cmd": "add_track", "name": "Bass", "instrument": "sampler", "zones": ZONES["bass"], "volume_db": -5, "color": "#5fd4ff",
     "params": {"release": 0.07, "decay": 2.0, "sustain": 0.6}},
    {"cmd": "add_track", "name": "Pad", "preset": "analog_pad", "volume_db": -20, "color": "#9d7bff",
     "params": {"cutoff": 750, "attack": 0.25, "release": 0.9, "f_attack": 0.6, "spread": 0.35}},
    {"cmd": "add_track", "name": "Keys", "instrument": "sampler", "zones": ZONES["rhodes"], "volume_db": -18, "pan": -0.12, "color": "#4ecdc4",
     "params": {"release": 0.25, "decay": 3.0, "sustain": 0.5}},
    {"cmd": "add_track", "name": "Guitar", "instrument": "sampler", "zones": ZONES["guitar_stac"], "volume_db": -15, "pan": 0.25, "color": "#5fffb0",
     "params": {"one_shot": "on", "release": 0.08}},
    {"cmd": "add_track", "name": "Guitar Lick", "instrument": "sampler", "zones": ZONES["guitar"], "volume_db": -13, "pan": 0.15, "color": "#7dffb0",
     "params": {"release": 0.35, "decay": 3.0, "sustain": 0.6}},
    {"cmd": "add_track", "name": "Space", "kind": "bus", "volume_db": -8, "color": "#8888aa"},
  ])
  apply("string tracks", strings_setup())
  apply("effects and routing", [
    {"cmd": "add_device", "track": "space", "kind": "reverb", "preset": "plate", "params": {"mix": 1.0, "decay": 2.2, "size": 0.6, "low_cut": 350, "damping": 0.45}},
    {"cmd": "add_device", "track": "kick", "kind": "eq", "params": {"hp_freq": 25}},
    {"cmd": "add_device", "track": "snare", "kind": "eq", "params": {"hp_freq": 40}},
    {"cmd": "add_device", "track": "snare", "kind": "reverb", "preset": "room", "params": {"mix": 0.2, "decay": 0.6}},
    {"cmd": "add_device", "track": "hats", "kind": "eq", "params": {"hp_freq": 300}},
    {"cmd": "add_device", "track": "bass", "kind": "compressor", "params": {"threshold": -20, "ratio": 4, "attack": 15, "release": 120, "makeup": 3}},
    {"cmd": "add_device", "track": "bass", "kind": "compressor", "sidechain": "kick", "params": {"threshold": -28, "ratio": 4, "attack": 1, "release": 90}},
    {"cmd": "add_device", "track": "bass", "kind": "eq", "params": {"hp_freq": 30, "low_freq": 90, "low_gain": 2.0, "mid1_freq": 320, "mid1_gain": -4, "mid1_q": 0.9, "mid2_freq": 900, "mid2_gain": 1.5}},
    {"cmd": "add_device", "track": "pad", "kind": "chorus", "params": {"rate": 0.3, "depth": 0.4, "mix": 0.25}},
    {"cmd": "add_device", "track": "pad", "kind": "eq", "params": {"hp_freq": 120, "mid1_freq": 350, "mid1_gain": -3}},
    {"cmd": "add_device", "track": "pad", "kind": "compressor", "sidechain": "kick", "params": {"threshold": -34, "ratio": 4, "attack": 2, "release": 160}},
    {"cmd": "add_device", "track": "keys", "kind": "chorus", "params": {"rate": 0.8, "depth": 0.5, "mix": 0.6}},
    {"cmd": "add_device", "track": "keys", "kind": "eq", "params": {"hp_freq": 200}},
    {"cmd": "add_device", "track": "guitar", "kind": "eq", "params": {"hp_freq": 250}},
    {"cmd": "add_device", "track": "guitar", "kind": "chorus", "params": {"rate": 0.5, "depth": 0.3, "mix": 0.25}},
    {"cmd": "add_device", "track": "guitar-lick", "kind": "chorus", "params": {"rate": 0.4, "depth": 0.4, "mix": 0.35}},
    {"cmd": "add_device", "track": "guitar-lick", "kind": "delay", "params": {"sync": "1/4", "feedback": 0.25, "mix": 0.18, "high_cut": 3500}},
    {"cmd": "set_send", "track": "guitar-lick", "target": "space", "gain_db": -9},
    {"cmd": "add_device", "track": "guitar", "kind": "delay", "params": {"sync": "1/8.", "feedback": 0.2, "mix": 0.12, "high_cut": 4000}},
    {"cmd": "set_send", "track": "snare", "target": "space", "gain_db": -14},
    {"cmd": "set_send", "track": "keys", "target": "space", "gain_db": -12},
    {"cmd": "set_send", "track": "guitar", "target": "space", "gain_db": -12},
    {"cmd": "set_send", "track": "pad", "target": "space", "gain_db": -14},
    {"cmd": "add_device", "track": "master", "kind": "eq", "params": {"hp_freq": 24, "mid2_freq": 3200, "mid2_gain": 2.0, "mid2_q": 0.7, "high_freq": 6000, "high_gain": 3.0}},
    {"cmd": "add_device", "track": "master", "kind": "compressor", "preset": "glue"},
    {"cmd": "add_device", "track": "master", "kind": "limiter", "params": {"gain": 2.0, "ceiling": -1.0, "release": 120}},
  ])

# -------------------------------------------------------------- arrangement
cmds = []


def clip(track, sec_name, start_bar, bars, notes):
    if notes:
        cmds.append({"cmd": "add_clip", "track": track, "name": sec_name, "start": f"{start_bar}.1.0", "length": f"{bars}b", "notes": "; ".join(notes)})


for si, (sec, start, chords, flavour) in enumerate(SECTIONS):
    nb = len(chords)
    following = SECTIONS[si + 1][2][0] if si + 1 < len(SECTIONS) else "Gm"
    kick, snare, hats, bass, pad, keys, gtr, lick = [], [], [], [], [], [], [], []
    strs = {opt: [] for opt in STRING_OPTIONS}
    with_strings = False
    for i, ch in enumerate(chords):
        bar = i + 1
        nxt = chords[i + 1] if i + 1 < nb else following
        last = bar == nb
        second_gm = ch == "Gm" and i > 0 and chords[i - 1] == "Gm"
        pad_len = 15.6
        drums = None
        with_bass = with_keys = False
        if flavour == "intro":
            drums = "rim" if bar >= 3 else None
            if bar == 8:
                hats += [n16("hat", bar, j, 1, 50 + 4 * (j - 8)) for j in range(8, 16, 2)]
        elif flavour == "groove":
            if bar <= 6:
                drums, with_bass, with_keys = "full", True, True
            elif bar == 7:  # the band drops out after beat 2, as in the original
                kick += [n16("kick", bar, 0, 1, 118), n16("kick", bar, 4, 1, 110)]
                snare += [n16("clap", bar, 4, 1, 100)]
                bass.append(n16("G1", bar, 0, 3, 108))
            else:
                snare += [n16("snare", bar, j, 1, 60 + 3 * j) for j in (0, 4, 8, 10, 12, 13, 14, 15)]
                hats += [n16("hat", bar, j, 1, 60) for j in (4, 6)]
                bass.append(n16("B1", bar, 15, 1, 92))
            with_strings = bar >= 5
        elif flavour in ("verse1", "verse2"):
            drums, with_bass, with_keys = "full", True, True
            if flavour == "verse2" or bar > 8:
                gtr += guitar_bar(bar, ch, "sparse") if bar % 2 == 1 or flavour == "verse2" else []
            if bar == nb:
                gtr += [n16(p, bar, j, 0.6, 96) for j in (3, 7) for p in CH[ch]["gtr"]]
        elif flavour == "pre":
            drums = "claps" if bar < nb else "build"
            if bar >= 5:
                gtr += guitar_bar(bar, ch, "sparse")
        elif flavour == "chorus":
            drums, with_bass, with_keys = "chorus", True, True
            gtr += guitar_bar(bar, ch, "funk")
            with_strings = True
        elif flavour == "turn":
            drums = "claps" if bar == 1 else "build"
            with_keys = True
            if bar == 2:
                bass += [n16("D2", bar, 8, 4, 100), n16(name(midi(CH[following]["root"]) - 1), bar, 14, 2, 96)]
        elif flavour == "bridge":
            drums = None if bar <= 4 else ("half" if bar < nb else "build")
            with_keys = bar > 4
            if bar in (5, 6, 7):
                bass.append(n16(CH[ch]["root"], bar, 0, 14, 96))
            if bar == nb:
                bass += [n16("G1", bar, 0, 8, 100), n16("Bb1", bar, 12, 2, 92), n16("B1", bar, 14, 2, 96)]
        elif flavour == "breakdown":
            drums = "rim" if bar <= 3 else ("pulse" if bar < nb else "build")
            with_keys = bar > 3
            gtr += guitar_bar(bar, ch, "sparse") if bar >= 5 else []
            if bar == nb:
                bass += [n16("G1", bar, 0, 8, 100), n16("Bb1", bar, 12, 2, 92), n16("B1", bar, 14, 2, 96)]
        elif flavour == "outro":
            if bar <= 6:
                drums, with_bass, with_keys = "chorus", True, True
                gtr += guitar_bar(bar, ch, "funk")
                with_strings = True
            elif bar == 7:  # the band stops on the downbeat; the guitar taps out the ending alone
                kick.append(n16("kick", bar, 0, 1, 118))
                hats.append(n16("crash", bar, 0, 8, 96))
                bass.append(n16("G1", bar, 0, 6, 108))
                with_strings = False
                for opt in STRING_OPTIONS:
                    strs[opt] += strings_end(opt, bar)
                lick += [n16(p, bar, j, 1.8, 96 - 2 * j) for j in range(2, 16, 2) for p in ("G3", "Bb3")]
                pad_len = 30
            else:
                lick += [n16(p, bar, j, 1.8, 62 - 3 * j) for j in (0, 2, 6, 10) for p in ("G3", "Bb3")]
                lick += [n16(p, bar, 12, 8, 60) for p in ("G3", "Bb3", "D4")]
        if drums:
            k, s, h = drum_bars(drums, bar, last=last and flavour in ("verse1", "verse2", "chorus"))
            kick += k
            snare += s
            hats += h
        if bar == 1 and flavour in ("groove", "verse1", "verse2", "chorus", "outro"):
            hats.append(n16("crash", bar, 0, 8, 100 if flavour in ("chorus", "outro") else 84))
        if with_bass:
            bass += bass_bar(bar, ch, nxt, busy=flavour != "verse1" or bar > 8)
        if with_keys:
            keys += keys_bar(bar, ch)
        if with_strings:
            for opt in STRING_OPTIONS:
                strs[opt] += strings_bar(opt, bar, ch, second_gm, nxt)
        if not (flavour == "outro" and bar == 8):
            vel = 84 if flavour in ("chorus", "outro") else 74
            pad += [n16(p, bar, 0, pad_len, vel) for p in CH[ch]["pad"]]
    if flavour == "intro":  # the clean guitar figure that answers the vocal in bars 5-8
        for bar, fig in ((5, [(6, "G3"), (10, "C4"), (12, "Eb4"), (14, "G4")]), (6, [(0, "F#4"), (2, "D4"), (4, "A3"), (6, "D4"), (10, "F#4"), (12, "A4"), (14, "F#4")]),
                          (7, [(0, "G4"), (6, "D4"), (10, "Bb3"), (14, "G4")]), (8, [(0, "D4"), (6, "Bb3"), (8, "G3")])):
            lick += [n16(p, bar, j, 6, 92) for j, p in fig]
    band = (("kick", kick), ("snare", snare), ("hats", hats), ("bass", bass), ("pad", pad), ("keys", keys), ("guitar", gtr), ("guitar-lick", lick))
    for track, notes in (() if STRINGS_ONLY else band) + tuple((strings_track(opt), strs[opt]) for opt in STRING_OPTIONS):
        clip(track, sec, start, nb, notes)

apply("string lines" if STRINGS_ONLY else "arrangement", cmds)
if STRINGS_ONLY:
    sys.exit(print(call("get_project").splitlines()[0]))

# ---------------------------------------------------------------- dynamics
bar_pos = lambda b: f"{b}.1.0"
apply("automation", [
    # the pad opens up into each chorus and closes again for the quiet sections
    {"cmd": "set_automation", "track": "pad", "target": "pad/synth:cutoff", "points": [
        [bar_pos(1), 320], [bar_pos(8), 320], [bar_pos(9), 800], [bar_pos(33), 320], [bar_pos(38), 1500], [bar_pos(39), 1700], [bar_pos(51), 800],
        [bar_pos(69), 320], [bar_pos(76), 1500], [bar_pos(77), 1700], [bar_pos(89), 320], [bar_pos(96), 1500], [bar_pos(97), 1800],
        [bar_pos(109), 900], [bar_pos(111), 1800], [bar_pos(117), 900]]},
    # quiet sections carry the pad on its own, so it comes up there
    {"cmd": "set_automation", "track": "pad", "target": "volume", "points": [
        [bar_pos(1), -14], [bar_pos(8), -14], [bar_pos(9), -20], [bar_pos(33), -20], ["33.2.0", -15], [bar_pos(38), -15], [bar_pos(39), -20],
        [bar_pos(69), -20], ["69.2.0", -15], [bar_pos(76), -15], [bar_pos(77), -20], [bar_pos(89), -20], ["89.2.0", -15], [bar_pos(96), -15], [bar_pos(97), -20]]},
])
print(call("get_project").splitlines()[0])
