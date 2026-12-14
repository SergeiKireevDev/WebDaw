#!/usr/bin/env python3
"""Give a project a played feel: nudge every note's start and velocity by a small random amount.

    python3 examples/humanize.py --project projects/uhi --url http://127.0.0.1:7891 [--timing 0.4] [--velocity 1.0] [--seed 1]

Works on the notes as they are in the project now (hand edits included) and applies the result
as one undo step. Notes that start together (a chord, an octave doubling) move together, with
only a hair of spread between them. A velocity never crosses into another sample layer, so a
note keeps the articulation it had. Running it again adds a second helping: undo first.
"""
import json
import random
import subprocess
import sys

args = sys.argv[1:]
opt = lambda name, default: args[args.index(name) + 1] if name in args else default
URL = opt("--url", "http://127.0.0.1:7891")
PROJECT = opt("--project", "projects/uhi")
DAW = opt("--daw", "./target/release/daw")
# scale the two kinds of variation separately; timing is the one that is felt first
TIMING = float(opt("--timing", "0.4"))
VELOCITY = float(opt("--velocity", "1.0"))
rng = random.Random(int(opt("--seed", "1")))
PPQ = 960

# (timing, velocity) spread per kind of part, as standard deviations in milliseconds and velocity
# steps, before --timing and --velocity scale them. The kick stays almost on the grid because everything else leans on it.
FEEL = [("kick", 1.0, 3), ("snare", 2.0, 4), ("hat", 2.5, 5), ("bass", 2.5, 3), ("pad", 5.0, 3)]
DEFAULT = (4.0, 4)
CHORD_MS, CHORD_VEL = 1.2, 2  # spread between the notes of one chord


def bell(sd):
    """A normal deviate cut off at two standard deviations: no note strays far."""
    return max(-2 * sd, min(2 * sd, rng.gauss(0, sd)))


project = json.load(open(f"{PROJECT}/project.json"))
tick_ms = 60000 / project["tempo"] / PPQ
commands, moved = [], 0
for t in project["tracks"]:
    timing, vel_sd = next(((ms, v) for key, ms, v in FEEL if key in t["id"]), DEFAULT)
    zones = (t.get("instrument") or {}).get("zones") or []
    layers = sorted({(z.get("vel_lo") or 1, z.get("vel_hi") or 127) for z in zones}) or [(1, 127)]
    for clip in t.get("clips", []):
        if clip.get("audio") or not clip["notes"]:
            continue
        chords = {}
        for n in clip["notes"]:
            chords.setdefault(n["start"], []).append(n)
        notes = []
        for start, chord in chords.items():
            shift, lift = bell(timing * TIMING), bell(vel_sd * VELOCITY)
            for n in chord:
                lo, hi = next(((a, b) for a, b in layers if a <= n["velocity"] <= b), (1, 127))
                spread = bell(CHORD_MS * TIMING) if len(chord) > 1 else 0
                notes.append({
                    "pitch": n["pitch"],
                    "start": max(0, round(start + (shift + spread) / tick_ms)) / PPQ,
                    "length": n["length"] / PPQ,
                    "velocity": max(lo, min(hi, round(n["velocity"] + lift + (bell(CHORD_VEL * VELOCITY) if len(chord) > 1 else 0)))),
                })
        moved += len(notes)
        commands.append({"cmd": "set_notes", "clip": clip["id"], "notes": notes})

r = subprocess.run([DAW, "call", "apply", "-", "--url", URL, "--project", PROJECT, "--actor", "claude"],
                   input=json.dumps({"label": "humanize", "commands": commands}), capture_output=True, text=True)
if r.returncode != 0:
    sys.exit(f"apply failed: {r.stderr.strip()}")
print(f"{moved} notes in {len(commands)} clips:", r.stdout.strip().splitlines()[0])
