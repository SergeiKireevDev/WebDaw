#!/usr/bin/env python3
"""Synthwave Night Drive — a recreation of synthwave_night_drive.mp3.

Measured from the reference: 105 BPM, A minor, ~48 bars of steady driving energy then a
4-bar fade. The rhythmic engine is a 16th-note synth arpeggio over a pulsing bass, with the
hi-hats sitting on the beat/8ths (so the 16th stream is the arp, not the hats). The harmony is
read as the classic synthwave i-VI-III-VII in A minor (Am-F-C-G); the bass leans on A and F,
the two roots the analysis picked up most strongly.

Everything synth is Surge XT; the drums are the layered kit from examples/neon_rain_kit.py.
This is a re-arrangement by ear and measurement, not a copy of the audio.

    daw serve --project projects/night-drive --port 7895
    python3 examples/night_drive.py [--url http://127.0.0.1:7895] [--project projects/night-drive]
"""
import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import neon_rain_kit as kit  # noqa: E402  (the drum kit, from assets/drumkits)

args = sys.argv[1:]
opt = lambda name, default: args[args.index(name) + 1] if name in args else default
URL = opt("--url", "http://127.0.0.1:7895")
PROJECT = opt("--project", "projects/night-drive")
DAW = opt("--daw", "./target/release/daw")

SURGE = "clap:org.surge-synth-team.surge-xt"
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
BPM = 105
TOTAL_BARS = 52
INTRO_END = 8          # bars 1-8 are the intro
FADE_START = 48        # the last full bar; 49-52 fade out

def call(tool, payload=None, check=True):
    r = subprocess.run([DAW, "call", tool, "-", "--url", URL, "--project", PROJECT, "--actor", "claude"],
                       input=json.dumps(payload or {}), capture_output=True, text=True)
    if r.returncode != 0:
        if check:
            sys.exit(f"{tool} failed: {r.stderr.strip()}")
        return None
    return r.stdout.strip()

def apply(label, commands):
    print(f"[{label}]", call("apply", {"label": label, "commands": commands}).splitlines()[0])

def midi(name):
    return NAMES.index(name[:-1]) + 12 * (int(name[-1]) + 1)

def name(m):
    return NAMES[m % 12] + str(m // 12 - 1)

# ------------------------------------------------------------------ harmony
# Measured from the reference: an A-minor pedal for the first 18 bars, then a hypnotic
# F - Am alternation (two bars each) from bar 19 to the end. Only two chords; the movement
# comes from the 16th-note arp and the drums, not from harmonic change.
PROG = [("Am", [57, 60, 64], 33),   # A minor: A3 C4 E4, bass root A1
        ("F",  [53, 57, 60], 29)]   # F major:  F3 A3 C4, bass root F1
PEDAL_BARS = 18                     # bars 1-18 sit on the Am pedal

def chord(bar):
    if bar <= PEDAL_BARS:
        return PROG[0]
    # 4-bar loop from bar 19: F F Am Am
    return PROG[1] if (bar - PEDAL_BARS - 1) % 4 < 2 else PROG[0]

# ------------------------------------------------------------------ note helpers
# A note as a DAW object: start/length in beats from the top of the song (clips start at 0).
def note(pitch, bar, idx, len16, vel=100):
    return {"pitch": pitch if isinstance(pitch, str) else name(pitch),
            "start": round((bar - 1) * 4 + idx * 0.25, 4),
            "length": round(len16 * 0.25, 4),
            "velocity": max(1, min(127, round(vel)))}

# ------------------------------------------------------------------ drums
# MIDI drum keys used by the sampler zones.
K, S, H, OH, CR, TL, TM, TH = 36, 38, 42, 46, 49, 41, 45, 48

def drums_for(bar):
    """One bar of the synthwave groove: four-on-the-floor kick, backbeat snare+clap, 8th hats
    with an open-hat lift, plus fills on the last bar of every 8."""
    out = {"kick": [], "snare": [], "hats": [], "toms": []}
    fill = (bar - INTRO_END) % 8 == 0 and bar > INTRO_END  # fill on the last bar of each 8-bar loop
    # kick: four on the floor
    for b in range(4):
        out["kick"].append(note(K, bar, b * 4, 1.4, 112 if b == 0 else 104))
    if bar > INTRO_END and (bar - INTRO_END) % 4 == 0:
        out["kick"].append(note(K, bar, 14, 1.0, 96))  # a pickup kick before the next loop
    # snare + clap on the backbeat
    for b in (1, 3):
        out["snare"].append(note(S, bar, b * 4, 1.2, 108))
    # hats: 8ths, opening up on the off-beats
    for i in range(8):
        slot = i * 2
        v = 84 if i % 2 == 0 else 70
        out["hats"].append(note(H, bar, slot, 0.9, v))
    out["hats"].append(note(OH, bar, 14, 1.6, 78))  # open-hat lift at the end of the bar
    if fill:
        # tom + snare fill over the last beat
        for i, (p, v) in enumerate([(TH, 96), (TM, 100), (TL, 104), (S, 108)]):
            out["toms"].append(note(p, bar, 12 + i, 1.0, v))
        out["snare"].append(note(S, bar, 15, 1.0, 112))
    return out

# ------------------------------------------------------------------ bass
def bass_for(bar):
    """The track's low-end engine: a driving 16th-note bass on the chord root (the reference's
    16th-note stream lives down here, its saturated harmonics filling 150-600 Hz). Accents on
    the downbeats, with an octave lift on the last 16th of every second bar."""
    _, _, root = chord(bar)
    out = []
    for i in range(16):
        v = 104 if i % 4 == 0 else (88 if i % 2 == 0 else 78)
        out.append(note(root, bar, i, 0.9, v))
    if (bar - INTRO_END) % 2 == 0:
        out.append(note(root + 12, bar, 15, 0.8, 96))  # octave lift into the next bar
    return out

# ------------------------------------------------------------------ arpeggio
def arp_for(bar):
    """A 16th-note up/down arpeggio over the chord, two octaves above the bass. This is the
    track's sparkle: a bright pluck that never stops once the groove is in."""
    _, tones, _ = chord(bar)
    ladder = sorted({t + o for t in tones for o in (0, 12, 24)})
    seq = ladder + ladder[-2:0:-1]  # up then back down, smooth
    out = []
    for i in range(16):
        p = seq[i % len(seq)]
        out.append(note(p, bar, i, 0.85, 88 + (12 if i % 4 == 0 else 0)))
    return out

# ------------------------------------------------------------------ engine
def engine_for(bar):
    """The 150-600 Hz engine the reference is built around: a rich, harmonically-full 16th-note
    arpeggio registered an octave below the sparkle arp. Its fundamentals drive the low-mid and
    its harmonics fill 600-2500 Hz, exactly like the reference's dominant-frequency sequence."""
    _, tones, _ = chord(bar)
    ladder = sorted({t + o for t in tones for o in (-12, 0, 12)})
    seq = ladder + ladder[-2:0:-1]  # up then back down
    out = []
    for i in range(16):
        p = seq[i % len(seq)]
        out.append(note(p, bar, i, 0.9, 92 + (10 if i % 4 == 0 else 0)))
    return out

# ------------------------------------------------------------------ pad
def pad_for(bar):
    """The chord held warm under everything, a slow pad."""
    _, tones, _ = chord(bar)
    return [note(t, bar, 0, 15.5, 76) for t in tones]

# ------------------------------------------------------------------ lead
# A lyrical A-minor melody over the F-Am alternation, entering at bar 25. The phrase is four
# bars (Am Am F F) so it stays in phase with the four-bar harmonic loop.
LEAD = {
    0: "E5 . . . A5 . C6 .",   # over Am
    1: "B5 . A5 . E5 . . .",   # over Am
    2: "F5 . . . A5 . C6 .",   # over F
    3: "A5 . . . F5 . . .",    # over F
}

def lead_for(bar):
    off = (bar - 25) % 4
    row = LEAD[off].split()
    out = []
    for i, p in enumerate(row):
        if p == ".":
            continue
        out.append(note(p, bar, i * 2, 1.7, 96))
    return out

# ------------------------------------------------------------------ build
def main():
    kit.prepare(PROJECT)
    made = ["kick", "snare", "hats", "toms", "gated", "space", "bass", "engine", "arp", "pad", "lead"]
    for t in made:
        call("apply", {"label": "reset", "commands": [{"cmd": "remove_track", "track": t}]}, check=False)
    for d in ("master/eq", "master/compressor", "master/limiter"):
        call("apply", {"label": "reset", "commands": [{"cmd": "remove_device", "device": d}]}, check=False)

    shot = {"one_shot": "on"}
    dev = lambda track, kind, params=None, **more: {"cmd": "add_device", "track": track, "kind": kind, "params": params or {}, **more}
    send = lambda track, target, gain: {"cmd": "set_send", "track": track, "target": target, "gain_db": gain}

    cmds = [
        {"cmd": "set_project", "name": "Synthwave Night Drive", "tempo": BPM, "length": f"{TOTAL_BARS}b"},
        # reverb buses
        {"cmd": "add_track", "name": "Gated", "kind": "bus", "volume_db": -8, "color": "#ffb347"},
        {"cmd": "add_track", "name": "Space", "kind": "bus", "volume_db": -9, "color": "#666699"},
        # drums
        {"cmd": "add_track", "name": "Kick", "instrument": "sampler", "zones": [kit.zone("kick-body", K)],
         "params": shot, "volume_db": -6, "color": "#ff5fa2"},
        {"cmd": "add_track", "name": "Snare", "instrument": "sampler", "zones": [kit.zone("snare-body", S)],
         "params": shot, "volume_db": -9, "color": "#ffb347"},
        {"cmd": "add_track", "name": "Hats", "instrument": "sampler",
         "zones": kit.rotation("hat", 4, H) + [kit.zone("ohat", OH, -8)] + kit.rotation("crash", 3, CR, -5),
         "params": shot, "volume_db": -15, "pan": 0.15, "color": "#ffe66d"},
        {"cmd": "add_track", "name": "Toms", "instrument": "sampler",
         "zones": [kit.zone("tom", n, root=TM) for n in (TL, TM, TH)],
         "params": shot, "volume_db": -11, "pan": -0.2, "color": "#ff8c5a"},
        # synths (Surge XT)
        {"cmd": "add_track", "name": "Bass", "instrument": SURGE, "patch": "Luna/Basses/Synthwave",
         "volume_db": -5, "color": "#5fd4ff"},
        {"cmd": "add_track", "name": "Engine", "instrument": SURGE, "patch": "Leads/Moogy Saw",
         "volume_db": 1, "pan": -0.05, "color": "#ffd166",
         "params": {"a_amp_eg_sustain": 0.0, "a_amp_eg_decay": 0.2, "a_amp_eg_release": 0.1}},
        {"cmd": "add_track", "name": "Arp", "instrument": SURGE, "patch": "Plucks/The 1980s",
         "volume_db": -9, "pan": -0.1, "color": "#4ecdc4",
         "params": {"a_amp_eg_sustain": 0.35, "a_amp_eg_decay": 0.2, "a_amp_eg_release": 0.1}},
        {"cmd": "add_track", "name": "Pad", "instrument": SURGE, "patch": "Pads/MKS-70 Warm Pad",
         "volume_db": -14, "color": "#9d7bff"},
        {"cmd": "add_track", "name": "Lead", "instrument": SURGE, "patch": "Vospi/Leads/Open Retro Lead",
         "volume_db": -8, "pan": 0.15, "color": "#ff6b6b"},
        # effects
        dev("gated", "reverb", {"mix": 1.0, "size": 0.35, "decay": 0.5, "predelay": 4, "damping": 0.2, "low_cut": 300, "width": 1.3}),
        dev("gated", "compressor", {"threshold": -30, "ratio": 8, "attack": 0.5, "release": 60, "makeup": 5}),
        dev("space", "reverb", {"mix": 1.0, "size": 0.9, "decay": 3.5, "predelay": 30, "damping": 0.35, "low_cut": 320, "width": 1.5}),
        dev("kick", "saturator", {"drive": 8, "mode": "tube", "output": -3}),
        dev("kick", "eq", {"hp_freq": 35, "low_freq": 65, "low_gain": 2, "mid1_freq": 300, "mid1_gain": -3, "mid2_freq": 3500, "mid2_gain": 3}),
        dev("snare", "eq", {"hp_freq": 120, "mid1_freq": 300, "mid1_gain": -3, "mid2_freq": 2000, "mid2_gain": 4, "high_freq": 6000, "high_gain": 2}),
        dev("hats", "eq", {"hp_freq": 400}),
        dev("bass", "saturator", {"drive": 10, "mode": "tube", "output": -4}),
        dev("bass", "compressor", {"threshold": -30, "ratio": 5, "attack": 1, "release": 90}, sidechain="kick"),
        dev("bass", "eq", {"hp_freq": 30, "low_freq": 80, "low_gain": -1, "mid1_freq": 300, "mid1_gain": -3, "mid2_freq": 1200, "mid2_gain": 4}),
        dev("engine", "eq", {"hp_freq": 90}),
        dev("arp", "filter", {"type": "lp", "cutoff": 12000, "resonance": 0.15}),
        dev("arp", "delay", {"sync": "1/8.", "feedback": 0.3, "mix": 0.22, "high_cut": 5000}),
        dev("arp", "eq", {"hp_freq": 220}),
        dev("pad", "filter", {"type": "lp", "cutoff": 6000, "resonance": 0.1}),
        dev("pad", "width", {"width": 1.3, "bass_mono": 250}),
        dev("lead", "saturator", {"drive": 8, "mode": "tanh", "output": -4}),
        dev("lead", "delay", {"sync": "1/8.", "feedback": 0.28, "mix": 0.2, "high_cut": 4500}),
        dev("lead", "eq", {"hp_freq": 250, "mid2_freq": 2800, "mid2_gain": 2}),
        # sends
        send("snare", "gated", -6),
        send("snare", "space", -16),
        send("pad", "space", -8),
        send("lead", "space", -10),
        send("arp", "space", -14),
        # master
        dev("master", "eq", {"hp_freq": 24, "mid1_freq": 900, "mid1_gain": -2.5, "mid1_q": 0.7, "mid2_freq": 3500, "mid2_gain": 4, "mid2_q": 0.7, "high_freq": 8000, "high_gain": 2.0}),
        dev("master", "compressor", preset="glue"),
        dev("master", "limiter", {"gain": 5.0, "ceiling": -1.0, "release": 120}),
    ]
    apply("session", cmds)

    # ------------------------------------------------------------------ arrangement
    drum_notes = {"kick": [], "snare": [], "hats": [], "toms": []}
    bass, engine, arp, pad, lead = [], [], [], [], []
    for bar in range(1, TOTAL_BARS + 1):
        d = drums_for(bar)
        for k in drum_notes:
            drum_notes[k] += d[k]
        if bar > INTRO_END:
            bass += bass_for(bar)
            engine += engine_for(bar)
            arp += arp_for(bar)
        pad += pad_for(bar)
        if bar >= 25 and bar < FADE_START:
            lead += lead_for(bar)

    # the intro: a filtered arp tease and a kick build into the groove
    for bar in (5, 6, 7):
        arp += arp_for(bar)
    for bar in (7, 8):
        for b in range(4):
            drum_notes["kick"].append(note(K, bar, b * 4, 1.4, 96))
    drum_notes["hats"].append(note(CR, 9, 0, 8, 100))  # crash as the groove lands

    arrangement = []
    for track, notes in [("kick", drum_notes["kick"]), ("snare", drum_notes["snare"]),
                         ("hats", drum_notes["hats"]), ("toms", drum_notes["toms"]),
                         ("bass", bass), ("engine", engine), ("arp", arp), ("pad", pad), ("lead", lead)]:
        if notes:
            arrangement.append({"cmd": "add_clip", "track": track, "start": "1.1.0",
                                "length": f"{TOTAL_BARS}b", "notes": notes})
    apply("arrangement", arrangement)

    # ------------------------------------------------------------------ dynamics
    bp = lambda b: f"{b}.1.0"
    apply("automation", [
        # the arp filter opens from dark to bright across the intro and first groove bars
        {"cmd": "set_automation", "track": "arp", "target": "arp/filter:cutoff",
         "points": [[bp(1), 600], [bp(5), 900], [bp(9), 12000], [bp(16), 12000], [bp(24), 9000],
                    [bp(25), 13000], [bp(40), 12000], [bp(48), 12000], [bp(52), 4000]]},
        # the pad filter breathes open over the track
        {"cmd": "set_automation", "track": "pad", "target": "pad/filter:cutoff",
         "points": [[bp(1), 1200], [bp(9), 6000], [bp(25), 7000], [bp(48), 7000], [bp(52), 2000]]},
        # the fade-out over the last four bars
        {"cmd": "set_automation", "track": "master", "target": "volume",
         "points": [[bp(1), 0], [bp(48), 0], [bp(49), -7], [bp(51), -22], [bp(52), -40]]},
    ])
    print(call("get_project").splitlines()[0])

if __name__ == "__main__":
    main()