#!/usr/bin/env python3
"""Neon Rain Showdown, rebuilt with Surge XT playing every synth part: the same notes as
examples/neon_rain.py (which this imports), but each part is three or four Surge patches
layered into a group bus, with a parallel distortion bus and three reverbs spreading the mix
across the stereo field. Loud, wide and dirty on purpose.

Needs Surge XT installed where the DAW finds it (~/.clap and ~/.local/share/surge-xt), and for
the drums the sample packs unpacked under assets/drumkits/extracted/ (see neon_rain_kit.py).

    daw serve --project projects/neon-rain --port 7892
    python3 examples/neon_rain_surge.py [--url http://127.0.0.1:7892] [--project projects/neon-rain]

Running it again replaces the tracks it made; examples/neon_rain.py puts the original back.
Most Surge patches have free-running oscillators, so two renders are not bit-identical.
"""
import json
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import neon_rain as nr  # noqa: E402  (builds the note lists; talks to the server only in main())
import neon_rain_kit as kit  # noqa: E402  (the layered drum kit, from assets/drumkits)

SURGE = "clap:org.surge-synth-team.surge-xt"
bp = lambda b: f"{b}.1.0"

# part -> layers: (track name, Surge patch, transpose, volume dB, pan, effects on the layer).
# Transpose makes up for patches that sound an octave below the key played.
LAYERS = {
    "bass": [
        ("Bass Sub", "Luna/Basses/Chonky Analog Bass 1", 0, -4.5, 0.0, []),
        ("Bass Grit", "Emu/Basses/Beefy Boi", 0, -9.0, 0.0, [("saturator", {"drive": 16, "mode": "hard", "output": -8}), ("eq", {"hp_freq": 70})]),
        ("Bass Reese", "Vospi/Basses/Primitive Reese", 12, -10.5, 0.0, [("eq", {"hp_freq": 160, "hp_slope": "24"}), ("width", {"width": 1.5})]),
    ],
    "riff": [
        ("Riff Left", "LinnStrument MPE/Guitars/Overdriven Guitar", 0, -10.0, -0.8, []),
        ("Riff Right", "Leads/Synth Guitar 1", 0, -2.5, 0.8, [("width", {"width": 0.4})]),
        ("Riff Top", "Luna/Leads/JP8K Supersaw", 12, -3.0, 0.0, [("eq", {"hp_freq": 300}), ("width", {"width": 1.2})]),
        ("Riff Grit", "Argitoth/Leads/Garbage Man", 0, -3.0, 0.0, [("saturator", {"drive": 20, "mode": "hard", "output": -10})]),
    ],
    # the lead: a hard mono saw that speaks in 3 ms, a thin layer that lives at 2-5 kHz and does
    # the piercing, and a dark layer that sounds an octave below for menace. All dead centre.
    "lead": [
        ("Lead Blade", "Leads/Turbo Solo", 0, -3.0, 0.0, []),
        ("Lead Edge", "Zoozither/Leads/Current", 0, -2.0, 0.0, [("eq", {"hp_freq": 500, "hp_slope": "24"})]),
        ("Lead Grim", "Basses/Evilous", 0, -2.5, 0.0, [("eq", {"hp_freq": 90}), ("saturator", {"drive": 10, "mode": "hard", "output": -5})]),
    ],
    "pad": [
        ("Pad Strings", "Luna/Strings/Alias Syn Strings", 0, 6.0, -0.3, []),
        ("Pad Thick", "Vincent Zauhar/Pads/Thicc Pad", 0, 4.0, 0.3, []),
        ("Pad Air", "Databroth/Pads/Crangellis", 12, -3.0, 0.0, [("eq", {"hp_freq": 500})]),
    ],
}
GROUPS = {  # part -> (group bus name, volume dB, colour)
    "bass": ("Bass", -1.5, "#5fd4ff"), "riff": ("Riff", -1.5, "#5fffb0"), "lead": ("Lead", -6.0, "#ff6b6b"),
"pad": ("Pad", -24.0, "#9d7bff"),
}
slug = lambda s: s.lower().replace(" ", "-")
dev = lambda track, kind, params=None, **more: {"cmd": "add_device", "track": track, "kind": kind, "params": params or {}, **more}
send = lambda track, target, gain: {"cmd": "set_send", "track": track, "target": target, "gain_db": gain}
# The lead bus: a little tube dirt, body around 260 Hz, a presence peak at 3 kHz with the fizz above 9 kHz shaved,
# levelled, and a short dark echo instead of a wash of reverb, so it stays up front. The riff
# ducks a couple of dB whenever the lead plays.
LEAD_CHAIN = [
    dev("lead", "saturator", {"drive": 9, "mode": "tube", "output": -4}),
    dev("lead", "eq", {"hp_freq": 100, "hp_slope": "24", "mid1_freq": 260, "mid1_gain": 3, "mid1_q": 0.8, "mid2_freq": 3000, "mid2_gain": 4.5, "mid2_q": 0.9, "high_freq": 9000, "high_gain": -3}),
    dev("lead", "compressor", {"threshold": -22, "ratio": 3, "attack": 12, "release": 110, "makeup": 2}),
    dev("lead", "delay", {"sync": "1/8", "feedback": 0.25, "mix": 0.14, "high_cut": 3500}),
    dev("riff", "compressor", {"threshold": -34, "ratio": 2.5, "attack": 6, "release": 160}, sidechain="lead"),
]
LEAD_SENDS = [send("lead", "space", -15), send("lead", "plate", -12)]


def main():
    K, S, H, OH, CR, TL, TM, TH = nr.K, nr.S, nr.H, nr.OH, nr.CR, nr.TL, nr.TM, nr.TH
    kit.prepare(nr.PROJECT)
    made = ["stab", "stab-pluck", "stab-bell", "stab-harpsi", "lead-scream", "lead-saw", "lead-wide", "kick-body", "kick-punch", "kick-click", "snare-body", "snare-crack", "snare-clap", "snare-roll", "kick", "snare", "hats", "toms", "boom", "drum-room", "space", "plate", "crush", "wide"] + list(GROUPS) + [slug(l[0]) for ls in LAYERS.values() for l in ls]
    for t in made:  # a re-run starts clean
        nr.call("apply", {"label": "reset", "commands": [{"cmd": "remove_track", "track": t}]}, check=False)
    for d in ("master/eq", "master/width", "master/compressor", "master/saturator", "master/limiter"):
        nr.call("apply", {"label": "reset", "commands": [{"cmd": "remove_device", "device": d}]}, check=False)

    shot = {"one_shot": "on"}
    drum = lambda name, zones, vol, pan=0.0, out=None, colour="#ffb347": {"cmd": "add_track", "name": name, "instrument": "sampler", "zones": zones, "params": shot, "volume_db": vol, "pan": pan, "color": colour, **({"output": out} if out else {})}
    cmds = [
        {"cmd": "set_project", "name": "Neon Rain Showdown (Surge XT)", "tempo": 110, "length": f"{nr.TOTAL_BARS}b"},
        # returns: a crushed drum room, a huge hall, a short wide plate, a chorused widener, and
        # a parallel distortion bus that everything heavy leans on
        {"cmd": "add_track", "name": "Drum Room", "kind": "bus", "volume_db": -5, "color": "#8888aa"},
        {"cmd": "add_track", "name": "Space", "kind": "bus", "volume_db": -4, "color": "#666699"},
        {"cmd": "add_track", "name": "Plate", "kind": "bus", "volume_db": -6, "color": "#7777aa"},
        {"cmd": "add_track", "name": "Wide", "kind": "bus", "volume_db": -10, "color": "#5566aa"},
        {"cmd": "add_track", "name": "Crush", "kind": "bus", "volume_db": -9, "color": "#aa5544"},
        # drums (see neon_rain_kit.py): kick and snare are group buses fed by their layers
        {"cmd": "add_track", "name": "Kick", "kind": "bus", "volume_db": -7, "color": "#ff5fa2"},
        drum("Kick Body", [kit.zone("kick-body", K)], -3, out="kick", colour="#ff5fa2"),
        drum("Kick Punch", [kit.zone("kick-punch", K)], -6, out="kick", colour="#ff5fa2"),
        drum("Kick Click", [kit.zone("kick-click", K)], -10, out="kick", colour="#ff5fa2"),
        {"cmd": "add_track", "name": "Snare", "kind": "bus", "volume_db": -6.5, "color": "#ffb347"},
        drum("Snare Body", [kit.zone("snare-body", S)], 0, out="snare"),
        drum("Snare Crack", [kit.zone("snare-crack", S)], -1.5, out="snare"),
        drum("Snare Clap", [kit.zone("snare-clap", S)], -6, out="snare"),
        drum("Snare Roll", kit.rotation("roll", 6, S), -4, out="snare"),
        drum("Hats", kit.rotation("hat", 4, H) + [kit.zone("ohat", OH, -8)] + kit.rotation("crash", 3, CR, -5), -15, pan=0.2, colour="#ffe66d"),
        drum("Toms", [kit.zone("tom", n, root=TM) for n in (TL, TM, TH)], -9.5, pan=-0.2, colour="#ff8c5a"),
        drum("Boom", [kit.zone("boom", K)], -6, colour="#b04a7a"),
    ]
    # synth parts: a group bus per part, fed by its Surge layers
    for part, (gname, gvol, colour) in GROUPS.items():
        cmds.append({"cmd": "add_track", "name": gname, "kind": "bus", "volume_db": gvol, "color": colour})
        for lname, patch, _, vol, pan, fx in LAYERS[part]:
            cmds.append({"cmd": "add_track", "name": lname, "instrument": SURGE, "patch": patch, "volume_db": vol, "pan": pan, "output": part, "color": colour})
            cmds += [dev(slug(lname), kind, params) for kind, params in fx]
    cmds += [
        # returns
        dev("drum-room", "reverb", {"mix": 1.0, "size": 0.75, "decay": 1.2, "predelay": 10, "damping": 0.2, "low_cut": 180, "width": 1.4}),
        dev("drum-room", "compressor", {"threshold": -34, "ratio": 12, "attack": 0.5, "release": 70, "makeup": 9}),
        dev("drum-room", "saturator", {"drive": 12, "mode": "hard", "output": -6}),
        dev("space", "saturator", {"drive": 8, "mode": "tube", "output": -3}),
        dev("space", "reverb", {"mix": 1.0, "size": 0.95, "decay": 5.5, "predelay": 35, "damping": 0.35, "low_cut": 320, "width": 1.5, "modulation": 0.5}),
        dev("space", "width", {"width": 1.5, "bass_mono": 250}),
        dev("plate", "reverb", {"mix": 1.0, "size": 0.45, "decay": 1.7, "predelay": 6, "damping": 0.25, "low_cut": 260, "width": 1.5}),
        dev("plate", "width", {"width": 1.6, "bass_mono": 250}),
        dev("wide", "chorus", {"rate": 0.7, "depth": 0.7, "mix": 1.0}),
        dev("wide", "reverb", {"mix": 0.6, "size": 0.2, "decay": 0.5, "predelay": 18, "damping": 0.4, "low_cut": 300, "width": 1.5}),
        dev("wide", "width", {"width": 1.5, "bass_mono": 300}),
        dev("crush", "saturator", {"drive": 28, "mode": "hard", "output": -12}),
        dev("crush", "eq", {"hp_freq": 140, "hp_slope": "24", "mid2_freq": 2200, "mid2_gain": 5, "mid2_q": 0.8, "lp_freq": 6500, "lp_slope": "24"}),
        dev("crush", "compressor", {"threshold": -28, "ratio": 10, "attack": 2, "release": 90, "makeup": 4}),
        # drums
        dev("kick-punch", "eq", {"hp_freq": 110, "hp_slope": "24"}),  # one layer owns the low end: no phase fights
        dev("kick-click", "eq", {"hp_freq": 1200, "hp_slope": "24"}),
        dev("snare-clap", "eq", {"hp_freq": 500}),
        dev("snare-clap", "width", {"width": 1.4}),
        dev("snare-roll", "eq", {"hp_freq": 140, "low_freq": 220, "low_gain": 3}),
        dev("kick", "eq", {"hp_freq": 35, "low_freq": 70, "low_gain": 1.5, "mid1_freq": 350, "mid1_gain": -4, "mid2_freq": 3500, "mid2_gain": 4}),
        dev("kick", "saturator", {"drive": 10, "mode": "hard", "output": -4}),
        dev("snare", "eq", {"hp_freq": 110, "mid1_freq": 300, "mid1_gain": -3, "mid2_freq": 1800, "mid2_gain": 4, "high_freq": 6000, "high_gain": 3}),
        dev("snare", "saturator", {"drive": 12, "mode": "hard", "output": -5}),
        dev("hats", "eq", {"hp_freq": 400}),
        dev("hats", "saturator", {"drive": 6, "mode": "tube", "output": -2}),
        dev("toms", "saturator", {"drive": 8, "mode": "tube", "output": -3}),
        dev("boom", "saturator", {"drive": 10, "mode": "tube", "output": -4}),
        dev("boom", "reverb", {"mix": 0.5, "size": 0.9, "decay": 4.0, "predelay": 25, "damping": 0.4, "width": 1.5}),
        # bass group: dirt, ducked by the kick, low end kept mono
        dev("bass", "saturator", {"drive": 12, "mode": "tube", "output": -5}),
        dev("bass", "compressor", {"threshold": -30, "ratio": 5, "attack": 1, "release": 80}, sidechain="kick"),
        dev("bass", "eq", {"hp_freq": 30, "low_freq": 80, "low_gain": -1, "mid1_freq": 300, "mid1_gain": -3, "mid2_freq": 1300, "mid2_gain": 4}),
        dev("bass", "width", {"width": 1.0, "bass_mono": 160}),
        # riff group: a filter for the fade-ins, then a wall of distortion
        dev("riff", "filter", {"type": "lp", "cutoff": 14000, "resonance": 0.15}),
        dev("riff", "saturator", {"drive": 18, "mode": "hard", "output": -9}),
        dev("riff", "eq", {"hp_freq": 95, "mid1_freq": 350, "mid1_gain": -3, "mid2_freq": 2600, "mid2_gain": 4, "lp_freq": 10000}),
        dev("riff", "compressor", {"threshold": -20, "ratio": 4, "attack": 8, "release": 120, "makeup": 2}),
        *LEAD_CHAIN,
        # pad group
        dev("pad", "filter", {"type": "lp", "cutoff": 6000, "resonance": 0.1}),
        dev("pad", "chorus", {"rate": 0.3, "depth": 0.4, "mix": 0.2}),
        dev("pad", "eq", {"hp_freq": 300, "mid1_freq": 500, "mid1_gain": -3, "mid2_freq": 2500, "mid2_gain": 3}),
        dev("pad", "width", {"width": 0.8, "bass_mono": 250}),
        # sends: the hall and plate carry the stereo picture, the crush bus the grit
        send("kick", "drum-room", -14), send("snare", "drum-room", -2), send("toms", "drum-room", -4), send("hats", "drum-room", -14),
        send("kick", "crush", -8), send("snare", "crush", -6), send("toms", "crush", -8),
        send("snare", "plate", -12), send("snare", "space", -16), send("toms", "space", -14), send("hats", "plate", -16),
        send("bass", "crush", -9),
        send("riff", "crush", -12), send("riff", "plate", -8), send("riff", "space", -14), send("riff", "wide", -12),
        *LEAD_SENDS,
        send("pad", "space", -5),
        # master: wide but mono below 120 Hz, glued, a little tube dirt, then loud
        dev("master", "eq", {"hp_freq": 24, "mid1_freq": 320, "mid1_gain": -3, "mid1_q": 0.8, "mid2_freq": 3500, "mid2_gain": 2.5, "mid2_q": 0.6, "high_freq": 8000, "high_gain": 1.0}),
        dev("master", "width", {"width": 1.15, "bass_mono": 120}),
        dev("master", "compressor", preset="glue"),
        dev("master", "saturator", {"drive": 4, "mode": "tube", "output": -2}),
        dev("master", "limiter", {"gain": 6.5, "ceiling": -1.0, "release": 120}),
    ]
    nr.apply("session", cmds)

    # arrangement: every drum layer plays its drum's notes (the snare split into backbeats and
    # rolls); every layer of a part plays that part's notes
    backbeat, rolls = kit.split_snare(nr.PARTS["snare"])
    drums = {"kick-body": nr.PARTS["kick"], "kick-punch": nr.PARTS["kick"], "kick-click": nr.PARTS["kick"],
             "snare-body": backbeat, "snare-crack": backbeat, "snare-clap": backbeat, "snare-roll": rolls,
             "hats": nr.PARTS["hats"], "toms": nr.PARTS["toms"], "boom": nr.PARTS["boom"]}
    cmds = [c for t, notes in drums.items() for c in nr.clips(t, notes)]
    for part, layers in LAYERS.items():
        for lname, _, transpose, *_ in layers:
            cmds += nr.clips(slug(lname), nr.PARTS[part], transpose=transpose)
    nr.apply("arrangement", cmds)

    # dynamics: the original automated the synths' own filters; here each group has a filter
    nr.apply("automation", [
        {"cmd": "set_automation", "track": "riff", "target": "riff/filter:cutoff", "points": [[bp(1), 700], [bp(4), 700], [bp(10), 14000], [bp(62), 14000], ["62.1.1", 2200], [bp(69), 9000], [bp(70), 16000]]},
        {"cmd": "set_automation", "track": "pad", "target": "pad/filter:cutoff", "points": [[bp(1), 1500], [bp(11), 7000], [bp(20), 5000], [bp(58), 5000], [bp(62), 14000], ["62.1.1", 4000], [bp(69), 10000], [bp(70), 5000], [bp(90), 8000], [bp(97), 1500]]},
        {"cmd": "set_automation", "track": "pad", "target": "volume", "points": [[bp(1), -30], [bp(3), -17], [bp(11), -17], [bp(20), -24], [bp(62), -24], ["62.1.1", -17], [bp(69), -17], [bp(70), -24], [bp(84), -24], [bp(90), -17], [bp(97), -17]]},
        # the hall swells in the breakdown and at the very end
        {"cmd": "set_automation", "track": "space", "target": "volume", "points": [[bp(1), -2], [bp(12), -4], [bp(62), -4], ["62.1.1", -1], [bp(69), -1], [bp(70), -4], [bp(90), -4], [bp(93), -1], [bp(97), -1]]},
    ])
    motion()
    humanize()
    print(nr.call("get_project").splitlines()[0])


def humanize(ms=2.0, vel=3, seed=11):
    """Nudge every note by up to `ms` milliseconds either way and up to `vel` velocity steps.
    The layers of one part (the tracks feeding one group bus) are one player: notes that
    sound together get the same nudge, so layers stay locked and only the performance moves.
    The snare roll track keeps the looser timing neon_rain_kit.split_snare() gave it.
    Works on the project as it is now; `--humanize-only` runs just this step."""
    project = json.load(open(os.path.join(nr.PROJECT, "project.json")))
    ticks = ms / (60000 / project["tempo"] / 960)
    cmds = []
    for t in project["tracks"]:
        player = t.get("output") or t["id"]
        for clip in t.get("clips", []):
            if clip.get("audio") or not clip["notes"]:
                continue
            notes = []
            for n in clip["notes"]:
                rng = random.Random(f"{seed}/{player}/{clip['start'] + n['start']}")
                shift, lift = rng.uniform(-ticks, ticks), rng.uniform(-vel, vel)
                start = n["start"] if t["id"] == "snare-roll" else max(0, round(n["start"] + shift))
                notes.append({"pitch": n["pitch"], "start": start / 960, "length": n["length"] / 960, "velocity": max(1, min(127, round(n["velocity"] + lift)))})
            cmds.append({"cmd": "set_notes", "clip": clip["id"], "notes": notes})
    nr.apply("humanize", cmds)


def new_lead():
    """On the project as it is now: take the stabs out and swap the lead for LAYERS["lead"],
    keeping the lead's notes as they are in the project. `--lead-only` runs just this step."""
    project = json.load(open(os.path.join(nr.PROJECT, "project.json")))
    tracks = {t["id"]: t for t in project["tracks"]}
    old = next(t for t in ("lead-saw", "lead-scream", "lead-wide", "lead-blade") if t in tracks)
    clips = tracks[old]["clips"]
    remove = [t for t in ("stab-pluck", "stab-bell", "stab-harpsi", "stab", "lead-scream", "lead-saw", "lead-wide") + tuple(slug(l[0]) for l in LAYERS["lead"]) if t in tracks]
    cmds = [{"cmd": "remove_track", "track": t} for t in remove]
    cmds += [{"cmd": "remove_device", "device": d["id"]} for d in tracks["lead"]["effects"]]
    cmds += [{"cmd": "remove_device", "device": d["id"]} for d in tracks["riff"]["effects"] if d.get("sidechain") == "lead"]
    cmds += [{"cmd": "remove_send", "track": "lead", "target": x["target"]} for x in tracks["lead"]["sends"]]
    cmds.append({"cmd": "set_track", "track": "lead", "volume_db": GROUPS["lead"][1]})
    for lname, patch, transpose, vol, pan, fx in LAYERS["lead"]:
        cmds.append({"cmd": "add_track", "name": lname, "instrument": SURGE, "patch": patch, "volume_db": vol, "pan": pan, "output": "lead", "color": GROUPS["lead"][2]})
        cmds += [dev(slug(lname), kind, params) for kind, params in fx]
        for c in clips:
            notes = [{"pitch": n["pitch"] + transpose, "start": n["start"] / 960, "length": n["length"] / 960, "velocity": n["velocity"]} for n in c["notes"]]
            cmds.append({"cmd": "add_clip", "track": slug(lname), "name": c["name"], "start": c["start"] / 960, "length": c["length"] / 960, "notes": notes})
    nr.apply("new lead, no stabs", cmds + LEAD_CHAIN + LEAD_SENDS)


def motion():
    """Automation that keeps the mix moving. High-frequency moves ease parts in and out around
    the section changes (filters close over the last bar and snap open on the downbeat, the
    bass and hats fade in from dark, reverb and delay swell into the changes), and slow small
    drifts inside the sections stop any eight bars sounding like the eight before. Replaces
    the lanes it names and touches nothing else; `--motion-only` runs just this step."""
    CHANGES = [20, 28, 36, 44, 52, 58, 70, 78, 84, 90]  # section starts with the band playing through

    def pos(bar):
        ticks = round((bar - 1) * 3840)
        return f"{ticks // 3840 + 1}.{ticks % 3840 // 960 + 1}.{ticks % 960}"

    def lane(track, target, points):
        points = sorted(points, key=lambda q: q[0])
        return {"cmd": "set_automation", "track": track, "target": target, "points": [[pos(b), v] for b, v in points]}

    def wave(first, last, lo, hi, period):
        """lo -> hi -> lo ... every `period` bars from `first` up to `last`."""
        return [(b, hi if i % 2 else lo) for i, b in enumerate(range(first, last, period))]

    def dips(base, low, peak, lead_in=1.0, settle=1.0, at=CHANGES):
        """Hold `base`, sink to `low` over `lead_in` bars before each change, jump to `peak` on
        the downbeat, come back to `base` over `settle` bars."""
        out = []
        for b in at:
            out += [(b - lead_in, base), (b - 0.02, low), (b, peak), (b + settle, base)]
        return out

    inside = lambda pts, spans: [q for q in pts if any(a <= q[0] < b for a, b in spans)]
    clear = lambda pts, at, before=1.0, after=1.0: [q for q in pts if not any(b - before <= q[0] <= b + after for b in at)]

    riff = [(1, 700), (4, 700), (10, 11000), (26, 11000)]
    riff += clear(wave(30, 52, 9000, 12000, 2) + wave(70, 94, 9500, 12500, 2), CHANGES)
    riff += dips(11000, 3000, 14000, at=[28, 36, 44, 78, 84, 90]) + [(51, 11000), (51.98, 3500), (52, 8500), (58, 8000), (61.9, 14000)]
    riff += [(62, 14000), (62.02, 2200), (69, 9000), (69.98, 5000), (70, 14000), (71, 11000), (94, 11000), (97, 2500)]

    hats = [(12, 5500), (14, 18000)] + clear(wave(16, 58, 13000, 19000, 4) + wave(70, 90, 13000, 19000, 4), CHANGES, 0.5, 0.5)
    hats += dips(17000, 6500, 20000, lead_in=0.5, settle=0.5) + [(59, 8000), (60.9, 20000), (66, 7000), (69.9, 16000), (90.5, 17000), (96, 5000)]

    bass_lp = [(12, 700), (13.5, 22000), (19.5, 22000), (19.98, 2500), (20, 22000), (57, 22000), (59.9, 1500), (62, 1400), (68, 3500), (69.9, 9000), (70, 22000), (90, 22000), (96, 1200)]
    bass_grit = [(12, 3.5), (20, 3), (35, 3), (36, 5.5), (51, 5.5), (52, 3.5), (62, 3), (69, 3), (70, 6), (89, 6), (90, 4)]

    pad_cut = [(1, 1500), (11, 7000), (20, 5000)] + wave(22, 58, 4200, 6200, 2) + [(58, 5000), (62, 14000), (62.02, 4000), (69, 10000), (70, 5000)] + wave(72, 90, 4500, 6500, 2) + [(90, 8000), (97, 1500)]
    pad_rate = wave(1, 98, 0.2, 0.45, 6)
    pad_width = [(1, 1.0), (11, 1.0), (12, 0.8), (61.9, 0.8), (62, 1.15), (69, 1.15), (70, 0.8), (89, 0.8), (90, 1.1), (97, 1.2)]

    plate = [(1, -6)] + [q for b in CHANGES + [62] for q in ((b - 1, -6), (b - 0.05, -2.5), (b + 0.25, -6))]
    fills = [(11, 12), (19, 20), (34, 36), (59, 62), (69, 70), (83, 84), (89, 90)]
    room = [(1, -5)] + [q for a, b in fills for q in ((a - 0.25, -5), (a, -2.5), (b - 0.05, -2), (b + 0.25, -5))]
    crush = [(1, -10), (20, -10), (35, -10), (36, -8), (44, -7.5), (51.5, -7.5), (52, -10), (58, -10), (61.9, -6), (62, -12), (69, -12), (70, -7.5), (78, -7), (84, -6), (90, -8), (97, -13)]
    snare_air = [(1, 3), (58, 3), (58.02, 0), (61.9, 5.5), (62, 3), (88, 3), (88.02, 1), (89.9, 5), (90, 3)]
    wide_rate = wave(1, 98, 0.5, 0.95, 8)
    lift = [(1, 1.0), (51.5, 1.0), (52, 0.4), (61.9, 0.4), (62, 0.0), (69.5, 0.0), (70, 1.8), (89.5, 1.8), (90, 1.0), (97, 0.0)]

    nr.apply("motion", [
        lane("riff", "riff/filter:cutoff", riff),
        lane("hats", "hats/eq:lp_freq", hats),
        lane("bass", "bass/eq:lp_freq", bass_lp),
        lane("bass", "bass/eq:mid2_gain", bass_grit),
        lane("pad", "pad/filter:cutoff", pad_cut),
        lane("pad", "pad/chorus:rate", pad_rate),
        lane("pad", "pad/width:width", pad_width),
        lane("plate", "volume", plate),
        lane("drum-room", "volume", room),
        lane("crush", "volume", crush),
        lane("snare", "snare/eq:high_gain", snare_air),
        lane("wide", "wide/chorus:rate", wide_rate),
        lane("master", "master/eq:high_gain", lift),
    ])


if __name__ == "__main__":
    if "--humanize-only" in sys.argv:
        humanize()
    elif "--lead-only" in sys.argv:
        new_lead()
    elif "--motion-only" in sys.argv:
        motion()
    else:
        main()
