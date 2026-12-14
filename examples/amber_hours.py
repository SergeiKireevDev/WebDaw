#!/usr/bin/env python3
"""Amber Hours — a deep house track.

121 BPM, F minor, built on a hypnotic two-chord vamp (Fm9 for two bars, Dbmaj9 for two) with
the movement coming from the groove instead of the harmony: four-on-the-floor kick with a soft
round weight, swung 16th hats with open-hat lifts on the off-beats, a deep syncopated sub bass,
a warm electric piano sidechain-pumping under the kick, a deep-house organ for counter-stabs,
a wide pad and a bell-pluck hook on a dotted-8th delay.

Structure (8-bar sections, 60 bars):
  1-8    intro: pad, filtered chords, hats, kick joins at bar 7
  9-16   groove A: the full low end lands
  17-24  groove B: hook and organ join
  25-32  breakdown: low end and kick out, chords and hook, filter riser into the drop
  33-48  peak: everything, organ stabs, hook
  49-56  outro: elements peel away
  57-60  fade

    daw serve --project projects/amber-hours --port 7897
    python3 examples/amber_hours.py [--url http://127.0.0.1:7897] [--project projects/amber-hours]
"""
import json
import os
import random
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import neon_rain_kit as kit  # noqa: E402  (the drum kit, from assets/drumkits)

args = sys.argv[1:]
opt = lambda name, default: args[args.index(name) + 1] if name in args else default
URL = opt("--url", "http://127.0.0.1:7897")
PROJECT = opt("--project", "projects/amber-hours")
DAW = opt("--daw", "./target/release/daw")

SURGE = "clap:org.surge-synth-team.surge-xt"
NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
BPM = 121
TOTAL_BARS = 60
SWING = 0.045  # beats: the odd 16ths lean late, ~58% swing
rng = random.Random(121)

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

def name(m):
    return NAMES[m % 12] + str(m // 12 - 1)

def note(pitch, bar, idx, len16, vel=100, swing=False):
    """A note as a DAW object. idx is a 16th-note slot in the bar; swing pushes odd slots late."""
    start = (bar - 1) * 4 + idx * 0.25
    if swing and idx % 2:
        start += SWING
    return {"pitch": pitch if isinstance(pitch, str) else name(pitch),
            "start": round(start, 4),
            "length": round(len16 * 0.25, 4),
            "velocity": max(1, min(127, round(vel)))}

# ------------------------------------------------------------------ sections
def section(bar):
    if bar < 9:
        return "intro"
    if bar < 17:
        return "groove_a"
    if bar < 25:
        return "groove_b"
    if bar < 33:
        return "break"
    if bar < 49:
        return "peak"
    if bar < 57:
        return "outro"
    return "fade"

def groove(bar):
    """True where the full low end plays: groove A/B, peak, and the first half of the outro."""
    return section(bar) in ("groove_a", "groove_b", "peak") or (section(bar) == "outro" and bar < 53)

# ------------------------------------------------------------------ harmony
# F minor, two chords, two bars each: the Fm9 pedal and its Dbmaj9 answer. The 9ths and the
# maj9 keep it soulful; the bass and the groove do the moving.
PROG = [("Fm9", [53, 56, 60, 63, 67], 41),   # F3 Ab3 C4 Eb4 G4, root F2
        ("Dbmaj9", [49, 53, 56, 60, 63], 37)]  # Db3 F3 Ab3 C4 Eb4, root Db2

def chord(bar):
    return PROG[0] if ((bar - 1) // 2) % 2 == 0 else PROG[1]

# ------------------------------------------------------------------ drums
K, S, H, OH, CR, TL, TM, TH = 36, 38, 42, 46, 49, 41, 45, 48

def drums_for(bar):
    """One bar of the deep house groove: soft four-on-the-floor, clap on the backbeat, swung
    16th hats with open-hat lifts on the off-beats, tom fills on the last bar of every 8."""
    out = {"kick": [], "clap": [], "hats": [], "toms": []}
    sec = section(bar)
    # kick: four on the floor, soft and round; a hair louder on the downbeat. Out in the break.
    if bar >= 7 and sec != "break":
        for b in range(4):
            v = (106 if b == 0 else 98) if groove(bar) else (88 if b == 0 else 80)
            out["kick"].append(note(K, bar, b * 4, 1.3, v))
    # clap on beats 2 and 4, only with the full groove
    if groove(bar):
        for b in (1, 3):
            out["clap"].append(note(S, bar, b * 4, 1.2, 100 + rng.randint(-4, 4)))
    # hats: swung 16ths, quiet; open hat on the off-beats once the groove is in
    if bar >= 5 and not (sec == "outro" and bar >= 53):
        for i in range(16):
            v = (66 if i % 4 == 0 else 50 if i % 2 == 0 else 42) + rng.randint(-4, 4)
            out["hats"].append(note(H, bar, i, 0.7, v, swing=True))
        if groove(bar):
            for i in (2, 6, 10, 14):  # the "and" of every beat
                out["hats"].append(note(OH, bar, i, 1.4, 56 + rng.randint(-4, 4), swing=True))
    if bar in (16, 24, 32):  # tom fill into the next section
        for i, (p, v) in enumerate([(TH, 92), (TM, 96), (TL, 100)]):
            out["toms"].append(note(p, bar, 12 + i, 1.0, v))
    return out

# ------------------------------------------------------------------ bass
def bass_for(bar):
    """The deep end: a round sub on the root, beat one long, then the off-beat 8ths that make
    it roll, with an octave lift into the next bar. Sidechain does the rest."""
    _, _, root = chord(bar)
    out = [note(root, bar, 0, 3.0, 104),                      # beat one, long and deep
           note(root, bar, 6, 1.4, 88),                        # and of 2
           note(root, bar, 10, 1.4, 88)]                       # and of 3
    lift = root + 12 if (bar % 4) != 0 else root + 7           # octave, or the 5th at the loop end
    out.append(note(lift, bar, 14, 1.4, 94))                   # and of 4, into the next bar
    return out

# ------------------------------------------------------------------ chords
def chords_for(bar):
    """The vamp, held warm under everything: whole-note 9th chords the sidechain pumps."""
    _, tones, _ = chord(bar)
    return [note(t, bar, 0, 15.6, 74) for t in tones]

# ------------------------------------------------------------------ organ
def organ_for(bar):
    """Counter-stabs on the off-beats, upper voicings, only where the hook lives."""
    _, tones, _ = chord(bar)
    upper = [t + 12 for t in tones[:3]]
    out = []
    for i in (6, 14):  # and of 2, and of 4
        for t in upper:
            out.append(note(t, bar, i, 1.2, 66 + rng.randint(-4, 4)))
    return out

# ------------------------------------------------------------------ pad
def pad_for(bar):
    _, tones, _ = chord(bar)
    return [note(t, bar, 0, 15.6, 62) for t in tones[:4]]

# ------------------------------------------------------------------ hook
# A four-bar bell-pluck line built on one syncopated cell — a pickup on the "and" of 2, two
# 8ths, then a held note — repeated four times: Ab4 C5 Eb5 rising to an F5 peak in bar 3 and
# resolving down to the 5th of Dbmaj9. Beats 1-1.5 stay empty so the groove breathes.
HOOK = {
    0: [(1.5, 68, 2, 88), (2.0, 72, 2, 96), (2.5, 75, 4, 92)],                    # over Fm9
    1: [(1.5, 72, 2, 88), (2.0, 68, 2, 92), (2.5, 73, 4, 94)],                    # over Dbmaj9
    2: [(1.5, 75, 2, 94), (2.0, 77, 2, 98), (2.5, 75, 4, 90)],                    # the lift
    3: [(1.5, 73, 2, 90), (2.0, 72, 2, 88), (2.5, 68, 4, 84)],                    # the answer
}

def hook_for(bar):
    out = []
    for beat, pitch, len16, vel in HOOK[(bar - 17) % 4]:
        out.append(note(pitch, bar, int(beat * 4), len16, vel + rng.randint(-3, 3)))
    return out

# ------------------------------------------------------------------ build
def main():
    kit.prepare(PROJECT)
    made = ["kick", "clap", "hats", "toms", "bass", "chords", "organ", "pad", "hook", "verb"]
    for t in made:
        call("apply", {"label": "reset", "commands": [{"cmd": "remove_track", "track": t}]}, check=False)
    for d in ("master/eq", "master/compressor", "master/limiter"):
        call("apply", {"label": "reset", "commands": [{"cmd": "remove_device", "device": d}]}, check=False)

    dev = lambda track, kind, params=None, **more: {"cmd": "add_device", "track": track, "kind": kind, "params": params or {}, **more}
    send = lambda track, target, gain: {"cmd": "set_send", "track": track, "target": target, "gain_db": gain}
    shot = {"one_shot": "on"}

    cmds = [
        {"cmd": "set_project", "name": "Amber Hours", "tempo": BPM, "length": f"{TOTAL_BARS}b"},
        # reverb bus
        {"cmd": "add_track", "name": "Verb", "kind": "bus", "volume_db": -10, "color": "#868e96"},
        # drums
        {"cmd": "add_track", "name": "Kick", "instrument": "sampler",
         "zones": [kit.zone("kick-body", K), kit.zone("kick-punch", K, -5)],
         "params": shot, "volume_db": -6.5, "color": "#ff7e67"},
        {"cmd": "add_track", "name": "Clap", "instrument": "sampler", "zones": [kit.zone("snare-clap", S)],
         "params": shot, "volume_db": -13, "color": "#ffc078"},
        {"cmd": "add_track", "name": "Hats", "instrument": "sampler",
         "zones": kit.rotation("hat", 4, H) + [kit.zone("ohat", OH, -6)] + kit.rotation("crash", 3, CR, -5),
         "params": shot, "volume_db": -15, "pan": 0.18, "color": "#a9e34b"},
        {"cmd": "add_track", "name": "Toms", "instrument": "sampler",
         "zones": [kit.zone("tom", n, root=TM) for n in (TL, TM, TH)],
         "params": shot, "volume_db": -12, "pan": -0.2, "color": "#ffa94d"},
        # bass: a built-in synth so the sub and the saw growl are one controlled voice
        {"cmd": "add_track", "name": "Bass", "instrument": "synth", "volume_db": -5, "color": "#4dabf7",
         "params": {"osc1_wave": "saw", "osc1_level": 0.9,
                    "osc2_wave": "saw", "osc2_fine": 7, "osc2_level": 0.6,
                    "sub_level": 0.55,
                    "filter_type": "lp", "filter_slope": 1, "cutoff": 1000, "resonance": 0.15, "env_amount": 22,
                    "f_attack": 0.001, "f_decay": 0.3, "f_sustain": 0.4,
                    "attack": 0.004, "decay": 0.25, "sustain": 0.8, "release": 0.09,
                    "mono": "on", "vel_sens": 0.3, "level": -4}},
        # synths (Surge XT)
        {"cmd": "add_track", "name": "Chords", "instrument": SURGE, "patch": "Keys/DX EP",
         "volume_db": 0, "color": "#b197fc"},
        {"cmd": "add_track", "name": "Organ", "instrument": SURGE, "patch": "Giana Brotherz/Organs/Deep Houser",
         "volume_db": -8, "pan": 0.1, "color": "#f783ac"},
        {"cmd": "add_track", "name": "Pad", "instrument": SURGE, "patch": "Pads/MKS-70 Warm Pad",
         "volume_db": -27, "color": "#66d9e8"},
        {"cmd": "add_track", "name": "Hook", "instrument": SURGE, "patch": "Plucks/Bell 2",
         "volume_db": -8, "pan": -0.08, "color": "#ffd43b"},
        # effects
        dev("verb", "reverb", {"mix": 1.0, "size": 0.55, "decay": 1.6, "predelay": 18, "damping": 0.3, "low_cut": 250, "width": 1.3}),
        dev("kick", "saturator", {"drive": 6, "mode": "tube", "output": -3}),
        dev("kick", "eq", {"hp_freq": 38, "low_freq": 60, "low_gain": -1, "mid1_freq": 300, "mid1_gain": -3}),
        dev("clap", "eq", {"hp_freq": 150, "mid2_freq": 2000, "mid2_gain": 4, "high_freq": 6000, "high_gain": 2}),
        dev("hats", "eq", {"hp_freq": 500}),
        dev("bass", "saturator", {"drive": 9, "mode": "tube", "output": -4}),
        dev("bass", "compressor", {"threshold": -30, "ratio": 6, "attack": 2, "release": 110, "makeup": 2}, sidechain="kick"),
        dev("bass", "eq", {"hp_freq": 28, "low_freq": 55, "low_gain": 0, "mid1_freq": 250, "mid1_gain": 1}),
        dev("chords", "compressor", {"threshold": -28, "ratio": 4, "attack": 4, "release": 160, "makeup": 1.5}, sidechain="kick"),
        dev("chords", "filter", {"type": "lp", "cutoff": 6000, "resonance": 0.12}),
        dev("chords", "eq", {"hp_freq": 160, "mid1_freq": 900, "mid1_gain": 1}),
        dev("chords", "delay", {"sync": "1/8.", "feedback": 0.25, "mix": 0.14, "high_cut": 4000}),
        dev("organ", "eq", {"hp_freq": 200, "mid2_freq": 1800, "mid2_gain": 2}),
        dev("pad", "filter", {"type": "lp", "cutoff": 4000, "resonance": 0.1}),
        dev("pad", "width", {"width": 1.4, "bass_mono": 300}),
        dev("hook", "delay", {"sync": "1/8.", "feedback": 0.32, "mix": 0.24, "high_cut": 5000}),
        dev("hook", "eq", {"hp_freq": 300, "mid2_freq": 3000, "mid2_gain": 1.5}),
        # sends
        send("clap", "verb", -8),
        send("chords", "verb", -10),
        send("organ", "verb", -12),
        send("pad", "verb", -8),
        send("hook", "verb", -10),
        # master
        dev("master", "eq", {"hp_freq": 24, "mid1_freq": 900, "mid1_gain": -2, "mid1_q": 0.7, "mid2_freq": 3500, "mid2_gain": 2.5, "mid2_q": 0.7, "high_freq": 9000, "high_gain": 2.5}),
        dev("master", "compressor", preset="glue"),
        dev("master", "limiter", {"gain": 6.0, "ceiling": -1.0, "release": 120}),
    ]
    apply("session", cmds)

    # ------------------------------------------------------------------ arrangement
    drum_notes = {"kick": [], "clap": [], "hats": [], "toms": []}
    bass, chords, organ, pad, hook = [], [], [], [], []
    for bar in range(1, TOTAL_BARS + 1):
        d = drums_for(bar)
        for k in drum_notes:
            drum_notes[k] += d[k]
        if groove(bar):
            bass += bass_for(bar)
        if bar >= 3:
            chords += chords_for(bar)
        if section(bar) in ("groove_b", "peak") or (section(bar) == "outro" and bar <= 50):
            organ += organ_for(bar)
        pad += pad_for(bar)
        if section(bar) in ("groove_b", "peak") or (section(bar) == "break" and bar >= 29):
            hook += hook_for(bar)

    # crashes as the sections land
    drum_notes["hats"] += [note(CR, 9, 0, 8, 92), note(CR, 33, 0, 8, 96)]

    arrangement = []
    for track, notes in [("kick", drum_notes["kick"]), ("clap", drum_notes["clap"]),
                         ("hats", drum_notes["hats"]), ("toms", drum_notes["toms"]),
                         ("bass", bass), ("chords", chords), ("organ", organ),
                         ("pad", pad), ("hook", hook)]:
        if notes:
            arrangement.append({"cmd": "add_clip", "track": track, "start": "1.1.0",
                                "length": f"{TOTAL_BARS}b", "notes": notes})
    apply("arrangement", arrangement)

    # ------------------------------------------------------------------ automation
    bp = lambda b: round((b - 1) * 4, 3)  # beats from the top of the song
    apply("automation", [
        # the chord filter: dark in the intro, open with the groove, darker in the break,
        # a riser into the drop, closing again over the fade
        {"cmd": "set_automation", "track": "chords", "target": "chords/filter:cutoff",
         "points": [[bp(1), 500], [bp(5), 900], [bp(9), 6000], [bp(24), 6000], [bp(25), 2500],
                    [bp(31), 1800], [bp(32.5), 9000], [bp(33), 7000], [bp(48), 7000],
                    [bp(53), 5000], [bp(57), 3500], [bp(60), 1500]]},
        # the pad breathes: up through the intro, back in the break, gone by the fade.
        # Volume automation replaces the fader, so these carry its -27 dB.
        {"cmd": "set_automation", "track": "pad", "target": "pad/filter:cutoff",
         "points": [[bp(1), 900], [bp(9), 4500], [bp(24), 4500], [bp(25), 2000],
                    [bp(32), 2500], [bp(33), 5000], [bp(56), 5000], [bp(60), 1800]]},
        {"cmd": "set_automation", "track": "pad", "target": "volume",
         "points": [[bp(1), -33], [bp(4), -27], [bp(24), -27], [bp(25), -31],
                    [bp(33), -27], [bp(56), -27], [bp(60), -35]]},
        # the fade over the last four bars
        {"cmd": "set_automation", "track": "master", "target": "volume",
         "points": [[bp(1), 0], [bp(56), 0], [bp(57), -5], [bp(58), -12], [bp(59), -24], [bp(60), -45]]},
        # the chords dip through the breakdown so the drop has somewhere to land
        {"cmd": "set_automation", "track": "chords", "target": "volume",
         "points": [[bp(1), 0], [bp(24), 0], [bp(25), -5], [bp(32), -5], [bp(33), 0]]},
    ])
    print(call("get_project").splitlines()[0])

if __name__ == "__main__":
    main()