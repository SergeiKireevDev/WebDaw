#!/usr/bin/env python3
"""The drum kit for examples/neon_rain_surge.py, built from the sample packs unpacked under
assets/drumkits/extracted/ (not in the repository). Every drum is several samples:

  kick    three layers at once: a LinnDrum body, a punchy mid layer, a noisy click
  snare   three layers at once for the backbeat (LinnDrum body, a crack, a wide clap), and a
          separate "roll" voice for fills, ghost notes and rolls: six different but closely
          matched snares played in rotation, so no two neighbouring strokes are the same file
  hats    four closely matched closed hats in rotation, an open hat, three crashes in rotation
  toms    one LinnDrum tom pitched to three notes

prepare() trims, peak-normalises and copies the samples into <project>/samples/kit/ (needs
ffmpeg). split_snare() sorts the written snare part into backbeats and roll strokes and gives
the roll strokes a drummer's unevenness: a weaker second hand, small timing and velocity drift.
"""
import os
import random
import re
import subprocess

SRC = "assets/drumkits/extracted"
AK = "akira/AKIRA | DRUM KIT/AKIRA | DRUM KIT/DRUM KIT/"
IN = "indietronica/indietronica multi kit by @____jared1993/drums/"
WS = "wavsupply/"
KIT = {  # file in samples/kit/ -> source
    "kick-body": IN + "kick/linndrum kick.wav",
    "kick-punch": AK + "KICK/KICK 01 2.WAV",
    "kick-click": AK + "KICK/KICK 03 2.WAV",
    "snare-body": IN + "snare/linndrum snare.wav",
    "snare-crack": WS + "Nick Mira - Contra (Drum Kit)/Snares/NM - Band Snare.wav",
    "snare-clap": WS + "KC Supreme - Parallels Vol. II (Drum Kit)/Claps/KC - Brute Clap.wav",
    "roll-1": WS + "Nick Mira - Magma (Drum Kit)/Snares/NM - Everyday Snare.wav",
    "roll-2": WS + "Nick Mira - Bodega (Drum Kit)/Snares & Claps/NM - Menthol (Snare).wav",
    "roll-3": WS + "JRHITMAKER - Graffiti (Drum Kit)/JRHITMAKER - Graffiti (Drum Kit)/Snares/JR - Led Zeppelin Snare.wav",
    "roll-4": WS + "JRHITMAKER - Graffiti (Drum Kit)/JRHITMAKER - Graffiti (Drum Kit)/Snares/JR - Pink Floyd Snare.wav",
    "roll-5": WS + "Josh Petruccio - Godfather (Drum Kit)/Snares/JP - Lair (snare).wav",
    "roll-6": WS + "Brackz - Saucegod Kit 3/SGK3 Snares/SGK3_Solid Hit Snare.wav",
    "hat-1": WS + "Nick Mira - Bodega (Drum Kit)/HiHats/NM - Lagoon (HiHat).wav",
    "hat-2": WS + "Nick Mira - Supersonic (Drum Kit)/HiHats/NM - Bish Whet HH.wav",
    "hat-3": WS + "WavSupply - The Martianz - Paradox Kit Vol.1 (Drum Kit)/Hats/Hi Hats/TM HH (2).wav",
    "hat-4": WS + "E-Trou – Zodiac (Drum Kit)/Hats/HH - Maxima.wav",
    "ohat": WS + "E-Trou – Zodiac (Drum Kit)/Hats/OH - Lava.wav",
    "crash-1": WS + "KC Supreme - Ziplock (Drum Kit)/Open Hats/KC - Clone Crash.wav",
    "crash-2": WS + "KC Supreme - Cyanide (Drum Kit)/Crash + Cymbals/KC - Siz Crash.wav",
    "crash-3": WS + "KC Supreme - Level Up (Drum Kit)/Crash/KC - X2 Crash.wav",
    "tom": IN + "perc/linndrum dry tom.wav",
    "boom": IN + "perc/low linn tom.wav",
}
DIR = "samples/kit/"
# Level trims in dB that bring the samples sharing a key to the same loudness (measured on the
# peak-normalised files), so the rotation changes the tone of a stroke and not its volume.
TRIM = {"roll-1": -3.5, "roll-2": -3.3, "roll-3": -6.7, "roll-4": -5.5, "roll-5": -5.6, "roll-6": 0.0,
        "hat-1": -6.2, "hat-2": -0.9, "hat-3": 0.0, "hat-4": -3.7, "crash-1": 0.0, "crash-2": -0.8, "crash-3": -1.7}


def prepare(project, force=False):
    """Convert the kit into <project>/samples/kit/: leading silence cut (so layers hit
    together), peak at -1 dB, 24-bit 44.1 kHz. Files already there are kept."""
    out_dir = os.path.join(project, DIR)
    os.makedirs(out_dir, exist_ok=True)
    for name, rel in KIT.items():
        src, dst = os.path.join(SRC, rel), os.path.join(out_dir, name + ".wav")
        if os.path.exists(dst) and not force:
            continue
        if not os.path.exists(src):
            raise SystemExit(f"missing sample: {src} (unpack the packs in assets/drumkits/ into {SRC}/)")
        trim = "silenceremove=start_periods=1:start_threshold=-50dB"
        probe = subprocess.run(["ffmpeg", "-v", "info", "-nostdin", "-i", src, "-af", trim + ",volumedetect", "-f", "null", "-"], capture_output=True, text=True).stderr
        peak = float(re.search(r"max_volume: ([-0-9.]+) dB", probe)[1])
        subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", "-i", src, "-af", f"{trim},volume={-1 - peak:.2f}dB", "-t", "6", "-ar", "44100", "-c:a", "pcm_s24le", dst], check=True)


def zone(name, note, gain=0.0, root=None, tune=0.0):
    return {"path": f"{DIR}{name}.wav", "root": note if root is None else root, "lo": note, "hi": note, "gain_db": gain + TRIM.get(name, 0.0), "tune": tune}


def rotation(prefix, count, note, gain=0.0):
    """`count` samples on one key: the sampler plays overlapping zones in rotation."""
    return [zone(f"{prefix}-{i}", note, gain) for i in range(1, count + 1)]


NOTE = re.compile(r"^(\S+) \{bar\}\.(\d+)\.(\d+) t(\d+) v(\d+)$")


def split_snare(notes, seed=7):
    """(backbeats, roll strokes) from the written snare part. A stroke belongs to a roll when
    it is a ghost note or has a neighbour a 16th away; accents inside a roll are also given
    to the backbeat layers, a little softer, so the roll's peaks keep their weight."""
    rng = random.Random(seed)
    parsed = []
    for bar, text in notes:
        pitch, beat, tick, length, vel = NOTE.match(text).groups()
        parsed.append([bar, (int(beat) - 1) * 960 + int(tick), pitch, int(length), int(vel)])
    parsed.sort(key=lambda n: (n[0], n[1]))
    at = lambda n: n[0] * 3840 + n[1]
    write = lambda bar, pos, pitch, length, vel: (bar, f"{pitch} {{bar}}.{pos // 960 + 1}.{pos % 960} t{length} v{max(1, min(127, round(vel)))}")
    main, rolls, run = [], [], 0
    for i, n in enumerate(parsed):
        near = any(0 <= j < len(parsed) and abs(at(parsed[j]) - at(n)) <= 240 for j in (i - 1, i + 1))
        if not near and n[4] >= 90:
            main.append(write(*n))
            run = 0
            continue
        bar, pos, pitch, length, vel = n
        run = run + 1 if i and at(n) - at(parsed[i - 1]) <= 240 else 0
        if vel >= 112:
            main.append(write(bar, pos, pitch, length, vel - 12))
        # the second hand is weaker; nothing lands exactly on the grid or at the written level
        vel = vel - (7 if run % 2 else 0) + rng.uniform(-4, 4)
        pos = max(0, min(3839, pos + round(rng.gauss(0, 5) + (4 if run % 2 else 0))))
        rolls.append(write(bar, pos, pitch, length, vel))
    return main, rolls
