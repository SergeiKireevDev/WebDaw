#!/usr/bin/env python3
"""Rebuild the instrumental of "Petit LoFi" (Piomz feat. SKI; 100 BPM lo-fi in D minor) from an
analysis of the recording: bar grid, drum pattern, bass line, piano chords, bell melody and
section layout were measured from separated stems. Every pitched part is played by Surge XT and
the drums are one-shots from the packs under assets/drumkits/extracted/, chosen by spectral
match to the original's hits, so this is a re-arrangement by transcription, not a copy of the
audio. The chopped vocal of the original is not recreated.

    daw serve --project projects/petit-lofi --port 7893
    python3 examples/petit_lofi.py [--url http://127.0.0.1:7893] [--project projects/petit-lofi] [--drums-only | --motion-only]

Running it again replaces the tracks it made.
"""
import json
import os
import random
import re
import subprocess
import sys

args = sys.argv[1:]
opt = lambda name, default: args[args.index(name) + 1] if name in args else default
URL = opt("--url", "http://127.0.0.1:7893")
PROJECT = opt("--project", "projects/petit-lofi")
DAW = opt("--daw", "./target/release/daw")
SURGE = "clap:org.surge-synth-team.surge-xt"
NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
TOTAL_BARS = 70

# ------------------------------------------------------------------ drum kit
SRC = "assets/drumkits/extracted/"
WS = "wavsupply/"
KIT = {  # file in samples/kit/ -> source. Every drum is several samples, layered or in rotation.
    # kick: three layers at once (the body, a dull lo-fi thump, a live knock for the attack)
    "kick": WS + "Nick Mira - Supersonic (Drum Kit)/Kicks/NM - ADHD Kick.wav",
    "kick-dust": WS + "WavSupply - Josh Petruccio - Supreme (Drum Kit + Sample Kit)/Kicks/JP - Lofi Kick.wav",
    "kick-knock": "indietronica/indietronica multi kit by @____jared1993/drums/kick/live2 kick.wav",
    # backbeat: three layers at once (wood rimshot, clap, a snare body underneath)
    "rim": WS + "WavSupply E-Trou - Joker (Drum Kit)/Snare/et - wood (rimshot).wav",
    "clap": WS + "LeauxFI – The 6ixGOD Drumkit/Claps & Snaps/Addict Clap.wav",
    "snare-body": WS + "KC Supreme - Cyanide (Drum Kit)/Snares/KC - Pan Snare.wav",
    # ghost notes and rolls: three rims in rotation, so neighbouring strokes are different files
    "ghost-1": WS + "Jo L_Z - Hidden Hills (Drum Kit)/Claps & Rims/(Rim) - Paw.wav",
    "ghost-2": WS + "Jo L_Z - Hidden Hills (Drum Kit)/Claps & Rims/(Rim) - Bloc.wav",
    "ghost-3": WS + "Jo L_Z - Hidden Hills (Drum Kit)/Claps & Rims/(Rim) - Plastic.wav",
    # hats: four closed hats in rotation, an open hat, a crash
    "hat-1": WS + "KC Supreme - Parallels (Drum Kit)/Hi Hats/KC - Live Hi Hat.wav",
    "hat-2": WS + "KC Supreme - Parallels (Drum Kit)/Hi Hats/KC - Shaker Hat.wav",
    "hat-3": WS + "Nick Mira - Contra (Drum Kit)/HH/NM - Sameold HH.wav",
    "hat-4": WS + "Nick Mira - Contra (Drum Kit)/HH/NM - Scold HH.wav",
    "ohat": WS + "WavSupply - Ricky Racks - The Billboard (Drum Kit)/Hi Hats/RacksJazzy(openhat).wav",
    "crash": WS + "KC Supreme - Ziplock (Drum Kit)/Open Hats/KC - Clone Crash.wav",
    # shakers: three in rotation
    "shaker-1": WS + "Nick Mira - Magma (Drum Kit)/Percs/NM - MedeivalShaker Perc.wav",
    "shaker-2": WS + "KC Supreme - Parallels (Drum Kit)/Percs/KC - Zay Shaker Evolved.wav",
    "shaker-3": WS + "Roy Major - Valhalla [Drum Kit]/Percs/RM - Perc Shaker.wav",
    # percussion: one sample per key
    "perc-rim": WS + "WavSupply - Josh Petruccio - Supreme (Drum Kit + Sample Kit)/Percs/JP - Rim Perc.wav",
    "perc-wood": WS + "KC Supreme - Parallels (Drum Kit)/Percs/KC - Wood Perc.wav",
    "perc-knock": WS + "WavSupply - Josh Petruccio - Supreme (Drum Kit + Sample Kit)/Percs/JP - Knock Perc.wav",
}
K, RIM, CLAP, HAT, SHK, OHAT, CRASH = 36, 37, 39, 42, 44, 46, 49
PRIM, PWOOD, PKNOCK = 60, 62, 64
DRUM_TRACKS = ("kick-body", "kick-dust", "kick-knock", "snare-rim", "snare-clap", "snare-body", "snare-ghost", "hats", "shaker", "perc")
LEVEL = {}  # sample -> mean level in dB of the prepared file, used to match the samples of a rotation


def prepare():
    """Copy the kit into <project>/samples/kit/: leading silence cut, peak at -1 dB, 24-bit."""
    out_dir = os.path.join(PROJECT, "samples/kit")
    os.makedirs(out_dir, exist_ok=True)
    detect = lambda path, af: subprocess.run(["ffmpeg", "-v", "info", "-nostdin", "-i", path, "-af", af + "volumedetect", "-t", "0.4", "-f", "null", "-"], capture_output=True, text=True).stderr
    for name, rel in KIT.items():
        src, dst = SRC + rel, os.path.join(out_dir, name + ".wav")
        if not os.path.exists(dst):
            if not os.path.exists(src):
                sys.exit(f"missing sample: {src} (unpack the packs in assets/drumkits/ into {SRC})")
            trim = "silenceremove=start_periods=1:start_threshold=-50dB"
            probe = subprocess.run(["ffmpeg", "-v", "info", "-nostdin", "-i", src, "-af", trim + ",volumedetect", "-f", "null", "-"], capture_output=True, text=True).stderr
            peak = float(re.search(r"max_volume: ([-0-9.]+) dB", probe)[1])
            subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", "-i", src, "-af", f"{trim},volume={-1 - peak:.2f}dB", "-t", "6", "-ar", "44100", "-c:a", "pcm_s24le", dst], check=True)
        LEVEL[name] = float(re.search(r"mean_volume: ([-0-9.]+) dB", detect(dst, ""))[1])


zone = lambda name, note, gain=0.0: {"path": f"samples/kit/{name}.wav", "root": note, "lo": note, "hi": note, "gain_db": gain}


def rotation(prefix, count, note, gain=0.0):
    """`count` samples on one key, played in rotation and trimmed to the level of the quietest."""
    names = [f"{prefix}-{i}" for i in range(1, count + 1)]
    quiet = min(LEVEL[n] for n in names)
    return [zone(n, note, gain + max(-9.0, quiet - LEVEL[n])) for n in names]


# ------------------------------------------------------------------ helpers
def call(tool, payload=None, check=True):
    r = subprocess.run([DAW, "call", tool, "-", "--url", URL, "--project", PROJECT, "--actor", "claude"],
                       input=json.dumps(payload or {}), capture_output=True, text=True)
    if r.returncode != 0 and check:
        sys.exit(f"{tool} failed: {r.stderr.strip()}")
    return r.stdout.strip()


def apply(label, commands):
    print(f"[{label}]", call("apply", {"label": label, "commands": commands}).splitlines()[0])


def midi(name):
    return NAMES.index(name[:-1]) + 12 * (int(name[-1]) + 1)


rng = random.Random(5)


def note(pitch, idx, len16, vel=90, loose=0.0):
    """(16th position in the bar, pitch, length in 16ths, velocity); `loose` is timing drift in 16ths."""
    p = midi(pitch) if isinstance(pitch, str) else pitch
    return (max(0.0, idx + rng.uniform(-loose, loose)), p, len16, max(1, min(127, round(vel + rng.uniform(-3, 3)))))


# ------------------------------------------------------------------ the four-bar loop
# Every part is a four-bar cycle. The piano plays Dm9 | D7sus4 | Am7/G | Am7/G over a bass that walks
# A | D | E | G -> B. (The original has G# there, a semitone clash with the piano; moved to G on request.) (F#3 and C#4 showed up in the mix spectrum, but they are the fifth
# harmonics of the bass notes D1 and A1, not piano notes, so the piano does not play them.)
def piano_bar(i, soft=False):
    v = -10 if soft else 0
    if i == 0:
        return [note(p, 0, 11.5, 80 + v) for p in ("D3", "A3", "C4", "E4")] + [note("F4", 0, 9, 90 + v), note("G4", 12, 3.8, 82 + v)]
    if i == 1:
        return [note("D3", 0, 15, 82 + v), note("G3", 0, 7.5, 72 + v), note("C4", 0, 8, 78 + v), note("G4", 0, 6, 88 + v)]
    if i == 2:
        return [note(p, 0, 14, vel + v) for p, vel in (("G3", 80), ("C4", 76), ("E4", 80), ("A4", 88))]
    return [note("G3", 0, 14, 80 + v), note("E4", 0, 14, 78 + v), note("A4", 0, 9, 86 + v), note("F4", 10, 5, 76 + v)]


BELLS = [
    [("D6", 4, 3), ("F6", 8, 3), ("G6", 11, 1.6), ("A6", 13, 3)],
    [("G6", 0, 3), ("E6", 4, 5), ("D6", 12, 2), ("C6", 14, 2)],
    [("E6", 2, 2), ("C6", 8, 1), ("D6", 9, 2), ("C6", 11, 1), ("F6", 12, 1), ("G6", 13, 1), ("A6", 14, 2)],
    [("G6", 2, 2), ("E6", 4, 3), ("C#6", 8, 3), ("D6", 12, 4)],
]


def bass_bar(i, bar):
    if i == 0:
        return [note("A1", 0, 15, 100)]
    if i == 1:
        return [note("D1", 0, 13.5, 100), note("E1", 14, 1, 96), note("F#1", 15, 1, 90)]
    if i == 2:
        return [note("E1", 0, 14, 100)]
    if bar == 44:  # the turn back into the full band climbs to C instead
        return [note("G1", 0, 7.8, 104), note("C2", 8, 8, 100)]
    if bar in (16, 36, 40, 52):
        return [note("G1", 0, 4.4, 102), note("G1", 5, 11, 96)]
    return [note("G1", 0, 4.4, 102), note("G1", 5, 3, 94), note("B1", 8, 8, 100)]


drng = random.Random(9)  # the drums have their own dice, so editing them leaves the other parts alone
SWING = 0.14  # every second 16th is this much of a 16th late


def hit(pitch, idx, vel, loose=0.05):
    late = SWING if round(idx) % 2 == 1 and abs(idx - round(idx)) < 0.01 else 0.0
    return (max(0.0, idx + late + drng.uniform(-loose, loose)), pitch, 1, max(1, min(127, round(vel + drng.uniform(-4, 4)))))


def drum_bar(i, bar, kind):
    """Notes for bar `i` of the four-bar cycle, as {track: [notes]}. The kick and backbeat
    positions are the original's; ghost notes, the hat line, shakers, percussion and the fills
    are added around them. kind: theme, theme+ (adds shaker and percussion), groove, break, outro."""
    d = {t: [] for t in DRUM_TRACKS}
    cycle = (bar - 1) // 4  # odd cycles answer the even ones with a few more notes

    def kick(idx, vel=112, ghost=False):
        d["kick-dust"].append(hit(K, idx, vel - (30 if ghost else 0), 0.02))
        if not ghost:
            d["kick-body"].append(hit(K, idx, vel, 0.02))
            d["kick-knock"].append(hit(K, idx, vel - 6, 0.02))

    def backbeat(idx, vel=102, clap=True):
        # rimshot, clap and body together, and the dry echo 130 ms later that the original's snare carries
        d["snare-rim"] += [hit(RIM, idx, vel, 0.02), hit(RIM, idx + 0.9, vel - 44, 0.02)]
        d["snare-body"].append(hit(RIM, idx, vel - 8, 0.02))
        if clap:
            d["snare-clap"].append(hit(CLAP, idx + 0.05, vel - 12, 0.03))

    ghost = lambda idx, vel: d["snare-ghost"].append(hit(RIM, idx, vel, 0.08))
    hat = lambda idx, vel, pitch=HAT: d["hats"].append(hit(pitch, idx, vel, 0.07))

    for idx in {0: (0,), 1: (0, 2), 2: (0, 10), 3: (4,)}[i]:
        kick(idx, 112 if idx in (0, 4) else 104)
    if kind == "outro":  # the kick pattern alone, with a hat and a rim tick fading behind it
        fade = max(0, 40 - 4 * (bar - 61))
        if fade > 8:
            hat(6, fade), hat(14, fade - 6), ghost(8, fade + 6)
        return d
    if bar == 24:  # the band drops out for a bar: kick on 2, two soft hats, a ghost roll back in
        hat(8, 44), hat(12, 48)
        for idx, vel in ((13, 34), (14, 46), (15, 60)):
            ghost(idx, vel)
        return d
    half = bar == 40  # the last bar before the drop stops after the backbeat
    backbeat(8 - (0.3 if i == 1 else 0.0))
    # ghost kicks and rim ghosts
    if cycle % 2 == 1 and i == 0:
        kick(7, 100, ghost=True)
    if i == 1 and not half:
        kick(15, 100, ghost=True)
    if i == 3 and cycle % 2 == 0:
        kick(11, 96, ghost=True)
    if kind != "break" and not half:
        for idx, vel in {0: ((7, 38),), 1: ((11, 34), (14, 30)), 2: ((7, 40), (15, 34)), 3: ((7, 36),)}[i]:
            ghost(idx, vel)
    # hats: offbeat 8ths lead, the beats are soft, a swung 16th here and there, an open hat to turn the cycle
    if kind != "break":
        for idx in range(0, 8 if half else 16, 2):
            if idx == 0 and i != 3 or idx == 8:
                continue  # leave the kick and the backbeat alone
            if idx == 14 and i == 1:
                hat(14, 66, OHAT)
            else:
                hat(idx, 82 if idx % 4 == 2 else 52)
        if not half:
            for idx in {0: (11,), 1: (3,), 2: (11, 13), 3: (3,)}[i] if cycle % 2 else {0: (), 1: (5,), 2: (11,), 3: ()}[i]:
                hat(idx, 34)
    # shaker: swung 16ths with the weight on the offbeat; 8ths only in the break
    if kind in ("groove", "theme+", "break") and not half:
        for idx in range(0, 16, 2 if kind == "break" else 1):
            d["shaker"].append(hit(SHK, idx, {0: 44, 1: 30, 2: 72, 3: 34}[idx % 4] - (8 if kind == "theme+" else 0), 0.09))
    if kind in ("groove", "theme+", "break") and not half:
        for idx, pitch, vel in {0: ((3, PRIM, 60),), 1: ((6, PKNOCK, 58), (13, PRIM, 50)), 2: ((3, PRIM, 60), (12, PWOOD, 54)), 3: ((6, PKNOCK, 56),)}[i]:
            d["perc"].append(hit(pitch, idx, vel, 0.06))
    # fills close each cycle, a different one each time
    if i == 3 and kind != "break" and not half:
        fill = {12: 1, 16: 2, 20: 3, 32: 1, 36: 2, 48: 3, 52: 1, 56: 2, 60: 4}.get(bar, 0)
        if fill == 1:  # the original's: two more backbeats
            backbeat(12, 92, clap=False), backbeat(13.7, 96, clap=False)
        elif fill == 2:  # a rim roll that grows into the next bar
            for idx, vel in ((12, 44), (13, 52), (14, 62), (14.5, 56), (15, 76)):
                ghost(idx, vel)
            kick(14, 96, ghost=True)
        elif fill == 3:  # kick and snare trade
            kick(12, 104), backbeat(13, 90, clap=False), kick(14, 100), ghost(15, 66), hat(15, 60, OHAT)
        elif fill == 4:  # the last one before the outro
            backbeat(12, 94, clap=False), backbeat(13.7, 98), ghost(14.6, 56), ghost(15.3, 70), hat(14, 70, OHAT)
    return d


def drop_roll():
    """The only drums in the drop: a rim roll that rises out of nothing over its last two beats."""
    return [hit(RIM, idx, 22 + 7 * n, 0.08) for n, idx in enumerate((8, 9, 10, 11, 12, 13, 14, 14.5, 15, 15.5))]


# (name, first bar, bars, what plays)
SECTIONS = [
    ("intro", 1, 8, {"piano"}, None),
    ("theme 1", 9, 8, {"piano", "bass", "bells", "pluck"}, "theme"),
    ("theme 2", 17, 8, {"piano", "bass", "bells", "pluck"}, "theme"),
    ("break", 25, 4, {"piano"}, "break"),
    ("groove 1", 29, 8, {"piano", "bass"}, "groove"),
    ("groove 2", 37, 4, {"piano", "bass", "pluck"}, "groove"),
    ("drop", 41, 4, {"piano", "bass"}, None),
    ("theme 3", 45, 8, {"piano", "bass", "bells", "pluck"}, "theme+"),
    ("theme 4", 53, 8, {"piano", "bass", "bells", "pluck"}, "theme+"),
    ("outro", 61, 8, {"piano"}, "outro"),
    ("end", 69, 2, {"ending"}, None),
]
# Every pitched part is a group bus fed by three Surge XT patches playing the same notes:
# part -> (group name, group fader, pan, colour, [(layer name, patch, transpose, fader, pan, params, effects)]).
# Transpose makes up for patches that sound an octave away from the key played; the layer faders
# were set from each patch's measured level, so the first layer leads and the others fill in under it.
LAYERS = {
    "bass": ("Bass", -9.5, 0.0, "#5fd4ff", [
        ("Bass Sub", "Basses/Sub 2", 12, 0.0, 0.0, {}, []),
        ("Bass Round", "Altenberg/Basses/Rounded", 12, -4.0, 0.0, {}, [("eq", {"hp_freq": 60})]),
        ("Bass Square", "Giana Brotherz/Basses/Warm Square", 12, -2.0, 0.0, {}, [("eq", {"hp_freq": 120, "lp_freq": 1100})]),
    ]),
    "piano": ("Piano", -8.0, 0.0, "#4ecdc4", [
        # the piano patch swells in over 0.3 s unless its filter envelope attack is zeroed, and the chords sound late
        ("Piano Grand", "Dan Maurer/Keys/Forte Piano", 0, 0.0, 0.0, {"a_filter_eg_attack": 0}, []),
        ("Piano Suitcase", "Keys/Soft Suitcase", 0, -3.5, -0.25, {}, []),
        ("Piano Tape", "Cybersoda/Keys/Tape Keys", 0, -7.5, 0.25, {}, []),
        ("Piano Pad", "Bluelight/Pads/Another Warm", 12, -14.0, 0.0, {}, [("eq", {"hp_freq": 200, "lp_freq": 2500}), ("width", {"width": 1.4})]),
    ]),
    "bells": ("Bells", -16.0, 0.2, "#9d7bff", [
        ("Bells Bell", "Plucks/Bell 2", 0, 0.0, 0.0, {}, []),
        ("Bells Box", "Plucks/Magic Music Box", -12, -3.5, 0.3, {}, []),
        ("Bells Air", "Plucks/Belle", 0, -7.0, -0.3, {}, [("eq", {"hp_freq": 900})]),
    ]),
    "pluck": ("Pluck", -10.0, -0.25, "#5fffb0", [
        ("Pluck Lofi", "Plucks/Lo-Fi Pluck", 0, 0.0, 0.0, {}, []),
        ("Pluck Tape", "A.Liv/Plucks/Taped Plucks", -12, -17.5, 0.2, {}, []),
        ("Pluck Kalimba", "Slowboat/Mallets/Kalimba", -12, -10.5, -0.2, {}, []),
    ]),
}
slug = lambda name: name.lower().replace(" ", "-")
PITCHED = tuple(LAYERS) + ("vinyl",)
OLD_PITCHED = PITCHED + tuple(slug(l[0]) for g in LAYERS.values() for l in g[4])


def text(bar_in_clip, n, transpose=0):
    idx, p, ln, vel = n
    ticks = round(idx * 240)
    return f"{p + transpose} {bar_in_clip}.{ticks // 960 + 1}.{ticks % 960} t{max(30, round(ln * 240))} v{vel}"


def arrangement(drums_only=False):
    cmds = []
    for name, start, bars, parts, kind in SECTIONS:
        tr = {t: [] for t in DRUM_TRACKS + PITCHED}  # track or part -> [(bar in clip, note)]
        for b in range(bars):
            bar, i, at = start + b, (start + b - 1) % 4, b + 1
            add = lambda track, notes: tr[track].extend((at, n) for n in notes)
            if kind:
                for track, notes in drum_bar(i, bar, kind).items():
                    add(track, notes)
            if bar == 44:
                add("snare-ghost", drop_roll())
            if b == 0 and name in ("theme 1", "theme 2", "theme 3", "theme 4", "groove 1"):
                add("hats", [(0, CRASH, 8, 74 if name != "groove 1" else 56)])
            if drums_only:
                continue
            if "piano" in parts:
                add("piano", piano_bar(i, soft=name in ("intro", "outro", "break")))
            if "ending" in parts and b == 0:
                add("piano", [note(p, 0, 30, v) for p, v in (("D3", 78), ("A3", 66), ("E4", 70), ("F4", 84))])
            if "bass" in parts:
                add("bass", bass_bar(i, bar))
            if "bells" in parts:
                add("bells", [note(p, idx, ln, 92 if idx % 4 == 0 else 82, 0.05) for p, idx, ln in BELLS[i]])
            if "pluck" in parts and bar % 8:
                add("pluck", [note("A4", idx, 2.5, vel, 0.04) for idx, vel in ((2, 70), (6, 78), (10, 70), (14, 76))])
            if name == "intro" and bar in (3, 4, 5):  # the pulse is heard on its own before the band comes in
                add("pluck", [note("A4", idx, 2.5, 60, 0.04) for idx in (2, 6, 10, 14)])
        clip = lambda track, notes: cmds.append({"cmd": "add_clip", "track": track, "name": name, "start": f"{start}.1.0", "length": f"{bars}b", "notes": "; ".join(notes)})
        for track, notes in tr.items():
            if not notes:
                continue
            if track in LAYERS:  # every layer of the part plays the part's notes
                for lname, _, transpose, *_ in LAYERS[track][4]:
                    clip(slug(lname), [text(at, n, transpose) for at, n in notes])
            else:
                clip(track, [text(at, n) for at, n in notes])
        if not drums_only:
            clip("vinyl", [f"C4 1.1.0 t{bars * 3840 - 20} v90" if name != "end" else "C4 1.1.0 t5400 v90"])
    return cmds


dev = lambda track, kind, params=None, **more: {"cmd": "add_device", "track": track, "kind": kind, "params": params or {}, **more}
send = lambda track, target, gain: {"cmd": "set_send", "track": track, "target": target, "gain_db": gain}
bp = lambda b: f"{b}.1.0"


OLD_DRUMS = ("kick", "snare", "hats", "drums", "dust", "shaker", "perc") + DRUM_TRACKS


def drum_session():
    """Tracks, effects and sends of the kit. Kick and snare are group buses fed by their layers;
    everything meets in the Drums bus, and a crushed parallel copy (Dust) sits underneath."""
    shot = {"one_shot": "on"}
    n = [0]

    def track(name, vol, colour, zones=None, pan=0.0, out="drums"):
        n[0] += 1
        base = {"cmd": "add_track", "name": name, "volume_db": vol, "pan": pan, "color": colour, "index": n[0]}
        if zones is None:
            return {**base, "kind": "bus", **({"output": out} if out else {})}
        return {**base, "instrument": "sampler", "zones": zones, "params": shot, "output": out}

    return [
        track("Drums", -1.5, "#ffb347", out=None),
        track("Dust", -11, "#aa7744", out=None),
        track("Kick", -5, "#ff5fa2"),
        track("Kick Body", 0, "#ff5fa2", [zone("kick", K)], out="kick"),
        track("Kick Dust", -5, "#ff5fa2", [zone("kick-dust", K)], out="kick"),
        track("Kick Knock", -9, "#ff5fa2", [zone("kick-knock", K)], out="kick"),
        track("Snare", -8, "#ffb347"),
        track("Snare Rim", 0, "#ffb347", [zone("rim", RIM)], out="snare"),
        track("Snare Clap", -3, "#ffb347", [zone("clap", CLAP)], out="snare"),
        track("Snare Body", -8, "#ffb347", [zone("snare-body", RIM)], out="snare"),
        track("Snare Ghost", 1, "#ffb347", rotation("ghost", 3, RIM), pan=-0.1, out="snare"),
        track("Hats", -15, "#ffe66d", rotation("hat", 4, HAT) + [zone("ohat", OHAT, -6), zone("crash", CRASH, -10)], pan=0.15),
        track("Shaker", -19, "#e6d98a", rotation("shaker", 3, SHK), pan=-0.3),
        track("Perc", -15, "#d9a066", [zone("perc-rim", PRIM), zone("perc-wood", PWOOD, -2), zone("perc-knock", PKNOCK, -2)], pan=0.3),
        # the kick bus keeps the lows out of the sub, as the original's kick does
        dev("kick-dust", "eq", {"lp_freq": 2500}),
        dev("kick-knock", "eq", {"hp_freq": 160, "lp_freq": 5000}),
        dev("kick", "eq", {"hp_freq": 75, "hp_slope": "24", "lp_freq": 6000, "low_freq": 70, "low_gain": -4, "mid1_freq": 130, "mid1_gain": 2, "mid1_q": 0.9}),
        dev("snare-body", "eq", {"hp_freq": 150, "lp_freq": 5000}),
        dev("snare-clap", "width", {"width": 1.3}),
        dev("snare-ghost", "eq", {"hp_freq": 250, "lp_freq": 7000}),
        dev("snare", "eq", {"hp_freq": 180, "lp_freq": 10000}),
        dev("snare", "saturator", {"drive": 5, "mode": "tube", "output": -2}),
        dev("hats", "eq", {"hp_freq": 500, "lp_freq": 11000}),
        dev("shaker", "eq", {"hp_freq": 900, "lp_freq": 9000}),
        dev("perc", "eq", {"hp_freq": 250, "lp_freq": 6500}),
        # the drum bus: dull and a little crushed, like a sampled break
        dev("drums", "saturator", {"drive": 6, "mode": "tube", "output": -2.5}),
        dev("drums", "compressor", {"threshold": -18, "ratio": 3, "attack": 12, "release": 110, "makeup": 2}),
        dev("drums", "eq", {"lp_freq": 11000}),
        # the dust bus: the same drums band-limited, distorted and flattened, mixed in low
        dev("dust", "eq", {"hp_freq": 220, "lp_freq": 3200, "lp_slope": "24"}),
        dev("dust", "saturator", {"drive": 20, "mode": "hard", "output": -10}),
        dev("dust", "compressor", {"threshold": -32, "ratio": 10, "attack": 1, "release": 80, "makeup": 6}),
        send("kick", "dust", -6), send("snare", "dust", -3), send("hats", "dust", -8), send("perc", "dust", -6),
        send("snare", "room", -10), send("hats", "room", -16), send("shaker", "room", -14), send("perc", "room", -8),
    ]


def drums_only():
    """Replace the drum tracks of the project as it is now and leave everything else alone."""
    prepare()
    for t in OLD_DRUMS:
        call("apply", {"label": "reset drums", "commands": [{"cmd": "remove_track", "track": t}]}, check=False)
    apply("drum kit", drum_session())
    apply("drum parts", arrangement(drums_only=True))
    # the bass ducks under the kick; the kick it listened to was just replaced
    call("apply", {"label": "bass sidechain", "commands": [{"cmd": "remove_device", "device": "bass/compressor"}]}, check=False)
    apply("bass sidechain", [dev("bass", "compressor", {"threshold": -26, "ratio": 4, "attack": 2, "release": 120}, sidechain="kick")])
    print(call("get_project").splitlines()[0])


def pitched_session():
    cmds = []
    for part, (gname, gvol, gpan, colour, layers) in LAYERS.items():
        cmds.append({"cmd": "add_track", "name": gname, "kind": "bus", "volume_db": gvol, "pan": gpan, "color": colour})
        for lname, patch, _, vol, pan, params, fx in layers:
            cmds.append({"cmd": "add_track", "name": lname, "instrument": SURGE, "patch": patch, "params": params, "volume_db": vol, "pan": pan, "output": part, "color": colour})
            cmds += [dev(slug(lname), kind, fxp) for kind, fxp in fx]
    return cmds


def main():
    prepare()
    for t in OLD_DRUMS + OLD_PITCHED + ("room",):  # a re-run starts clean
        call("apply", {"label": "reset", "commands": [{"cmd": "remove_track", "track": t}]}, check=False)
    for d in ("master/eq", "master/saturator", "master/compressor", "master/limiter"):
        call("apply", {"label": "reset", "commands": [{"cmd": "remove_device", "device": d}]}, check=False)
    apply("session", [
        {"cmd": "set_project", "name": "Petit LoFi (instrumental)", "tempo": 100, "length": f"{TOTAL_BARS}b"},
        {"cmd": "add_track", "name": "Room", "kind": "bus", "volume_db": -8, "color": "#8888aa"},
        *drum_session(),
        *pitched_session(),
        {"cmd": "add_track", "name": "Vinyl", "instrument": SURGE, "patch": "FX/Vinyl", "volume_db": -14, "color": "#777777"},
        # a small dark room shared by everything but the bass
        dev("room", "reverb", {"mix": 1.0, "size": 0.45, "decay": 1.4, "predelay": 12, "damping": 0.6, "low_cut": 250}),
        dev("room", "eq", {"lp_freq": 5000}),
        # bass group: a little dirt so it reads on small speakers, ducked by the kick
        dev("bass", "saturator", {"drive": 12, "mode": "tube", "output": -6}),
        dev("bass", "eq", {"hp_freq": 28, "lp_freq": 1500, "low_freq": 62, "low_gain": -9, "mid1_freq": 170, "mid1_gain": 6, "mid1_q": 0.7}),
        dev("bass", "compressor", {"threshold": -26, "ratio": 4, "attack": 2, "release": 120}, sidechain="kick"),
        dev("bass", "width", {"width": 1.0, "bass_mono": 150}),
        # piano group: dark, wobbly and soft-clipped, the centre of the record
        dev("piano", "eq", {"hp_freq": 55, "lp_freq": 5000, "low_freq": 260, "low_gain": 5, "mid1_freq": 170, "mid1_gain": 6, "mid1_q": 0.8, "mid2_freq": 700, "mid2_gain": -6, "mid2_q": 0.7, "high_freq": 1500, "high_gain": 4}),
        dev("piano", "chorus", {"rate": 0.35, "depth": 0.45, "mix": 0.3}),
        dev("piano", "saturator", {"drive": 5, "mode": "tube", "output": -2}),
        send("piano", "room", -9),
        dev("bells", "eq", {"hp_freq": 600, "lp_freq": 7000}),
        dev("bells", "delay", {"sync": "1/8.", "feedback": 0.3, "mix": 0.22, "high_cut": 3500}),
        send("bells", "room", -6),
        dev("pluck", "eq", {"hp_freq": 300}),
        dev("pluck", "filter", {"type": "lp", "cutoff": 3000, "resonance": 0.2}),
        dev("pluck", "delay", {"sync": "1/4", "feedback": 0.2, "mix": 0.12, "high_cut": 2500}),
        send("pluck", "room", -8),
        dev("vinyl", "eq", {"hp_freq": 400, "lp_freq": 8000}),
        # master: band-limited like tape, glued, gently loud
        dev("master", "eq", {"hp_freq": 28, "lp_freq": 14000, "mid1_freq": 300, "mid1_gain": -1.5, "mid1_q": 0.8}),
        dev("master", "saturator", {"drive": 3, "mode": "tube", "output": -1.5}),
        dev("master", "compressor", preset="glue"),
        dev("master", "limiter", {"gain": 8.0, "ceiling": -1.0, "release": 150}),
    ])
    apply("arrangement", arrangement())
    motion()
    print(call("get_project").splitlines()[0])


def motion():
    """All the automation. Two kinds of move: transitions (filters close over the last bar of a
    section and open on the next downbeat, the room swells into the change) and slow drifts
    inside the sections (chorus, delay, filter and saturation settings that never sit still).
    Replaces the lanes it names; `--motion-only` runs just this step."""
    def pos(bar):
        ticks = round((bar - 1) * 3840)
        return f"{ticks // 3840 + 1}.{ticks % 3840 // 960 + 1}.{ticks % 960}"

    def lane(track, target, points):
        return {"cmd": "set_automation", "track": track, "target": target, "points": [[pos(b), v] for b, v in sorted(points, key=lambda q: q[0])]}

    def wave(first, last, lo, hi, period):
        """lo -> hi -> lo ... one value every `period` bars from `first` up to `last`."""
        return [(first + k * period, hi if k % 2 else lo) for k in range(int((last - first) / period) + 1)]

    def swell(base, top, at, lead=1.0, back=0.5):
        """Hold `base`, rise to `top` over `lead` bars before each bar in `at`, fall back after it."""
        return [q for b in at for q in ((b - lead, base), (b - 0.03, top), (b + back, base))]

    CHANGES = [9, 17, 25, 29, 37, 41, 45, 53, 61, 69]
    E = 0.02  # just before the downbeat
    cmds = [
        # ---- transitions
        # piano: opens through the intro, shuts at the end of each passage and reopens on the downbeat
        lane("piano", "piano/eq:lp_freq", [(1, 1800), (8, 3800), (9 - E, 2600), (9, 5200), (16.5, 5200), (17 - E, 3000), (17, 5400), (24, 5200), (25 - E, 1700), (25, 3400),
                                           (28.5, 3000), (29 - E, 2200), (29, 4800), (36.5, 4800), (37 - E, 3000), (37, 5000), (40, 4600), (41 - E, 1300), (44, 1500), (45 - E, 4200), (45, 5600),
                                           (52.5, 5400), (53 - E, 3200), (53, 5800), (60, 5400), (61 - E, 2000), (61, 3600), (69, 2400), (70.9, 700)]),
        # bass: comes in dark and opens over two bars; shut in the drop, pulled open into the last themes
        lane("bass", "bass/eq:lp_freq", [(9, 260), (11, 1500), (24, 1500), (25 - E, 400), (29, 320), (30, 1500), (40, 1500), (41, 420), (44, 480), (45 - E, 1200), (45, 1600), (60, 1500), (61 - E, 300)]),
        # drums: enter under a low-pass, and before the big changes a high-pass thins them for half a bar and lets go on the downbeat
        lane("drums", "drums/eq:lp_freq", [(9, 2200), (10.5, 11000), (24, 11000), (25, 6500), (28.5, 6500), (29, 11000), (39.5, 11000), (41 - E, 1400), (44, 1400), (45, 12000), (60, 11000), (61 - E, 5000), (61, 4200), (69, 1500)]),
        lane("drums", "drums/eq:hp_freq", [(1, 20)] + [q for b in (17, 29, 37, 45, 53) for q in ((b - 0.5, 20), (b - E, 480), (b, 20))]),
        # bells: start muffled and brighten over their first eight bars, each time they come back
        lane("bells", "bells/eq:lp_freq", [(9, 2600), (16, 7500), (17 - E, 4000), (17, 8000), (24.5, 8000), (25, 3000), (45, 3200), (49, 8000), (52.5, 8000), (53 - E, 4200), (53, 8500), (60, 8000), (61, 3000)]),
        # the room swells into every change, and its tail is longer where the band is thin
        lane("room", "volume", [(1, -8)] + swell(-8, -3.5, CHANGES)),
        lane("room", "room/reverb:decay", [(1, 2.2), (8, 2.2), (9, 1.4), (24.5, 1.4), (25, 2.4), (28.5, 2.4), (29, 1.4), (40.5, 1.4), (41, 2.8), (44.5, 2.8), (45, 1.4), (60.5, 1.4), (61, 2.6), (70, 3.2)]),
        # the whole mix closes a little through the drop and for good at the end
        lane("master", "master/eq:lp_freq", [(1, 14000), (40.5, 14000), (41, 9000), (44.5, 9000), (45, 14000), (66, 14000), (70.9, 3500)]),
        lane("vinyl", "volume", [(1, -12), (9, -15), (41, -15), (44.75, 5), (45, -15), (61, -15), (62, -12), (70, -12), (70.75, -40)]),
        # ---- drifts inside the sections
        # piano: the tape wobble speeds up and slows down, and is deeper in the quiet passages
        lane("piano", "piano/chorus:rate", wave(1, 70, 0.22, 0.6, 3)),
        lane("piano", "piano/chorus:depth", wave(1, 70, 0.35, 0.6, 5)),
        lane("piano", "piano/chorus:mix", [(1, 0.45), (9, 0.28), (25, 0.5), (29, 0.28), (41, 0.55), (45, 0.26), (60, 0.3), (61, 0.5), (70, 0.6)]),
        lane("piano", "piano/saturator:drive", [(1, 3), (9, 5), (17, 6.5), (25, 3.5), (29, 5), (37, 6.5), (41, 3), (45, 6), (53, 8), (61, 4), (70, 2)]),
        lane("piano-pad", "volume", [(1, -20), (9, -14), (17, -12), (25, -9), (29, -14), (37, -12), (41, -8), (45, -13), (53, -11), (61, -9), (70, -9)]),
        # bells: the echo builds across every eight bars and resets, and the melody wanders across the stereo field
        lane("bells", "bells/delay:feedback", [(9, 0.18), (16.9, 0.48), (17, 0.2), (24.9, 0.55), (45, 0.18), (52.9, 0.48), (53, 0.22), (60.9, 0.6)]),
        lane("bells", "bells/delay:mix", [(9, 0.14), (16.9, 0.28), (17, 0.16), (24.9, 0.34), (45, 0.14), (52.9, 0.28), (53, 0.18), (60.9, 0.38)]),
        lane("bells", "pan", wave(9, 61, -0.1, 0.4, 4)),
        # pluck: its filter breathes every two bars, a little wider each section
        lane("pluck", "pluck/filter:cutoff", wave(1, 25, 1400, 3600, 2) + wave(29, 41, 1200, 4200, 2) + wave(45, 61, 1600, 5200, 2)),
        lane("pluck", "pluck/delay:mix", [(1, 0.25), (9, 0.1), (24, 0.2), (37, 0.12), (40.9, 0.3), (45, 0.1), (60, 0.24)]),
        # bass: more grit each time the theme returns
        lane("bass", "bass/saturator:drive", [(9, 9), (17, 12), (25, 12), (29, 10), (37, 13), (41, 8), (45, 13), (53, 16), (61, 16)]),
        # drums: the hats' top end drifts, the shaker moves side to side, the dust comes up as the track goes on
        lane("hats", "hats/eq:lp_freq", wave(9, 61, 8500, 12500, 2)),
        lane("shaker", "pan", wave(25, 61, -0.45, -0.05, 3)),
        lane("dust", "volume", [(9, -14), (17, -11), (25, -9), (29, -11), (37, -9.5), (45, -10), (53, -8), (61, -8), (69, -14)]),
        lane("drums", "drums/saturator:drive", [(9, 4), (17, 6), (29, 5), (37, 7), (45, 6), (53, 8.5), (61, 5)]),
    ]
    apply("motion", cmds)


if __name__ == "__main__":
    drums_only() if "--drums-only" in args else motion() if "--motion-only" in args else main()
