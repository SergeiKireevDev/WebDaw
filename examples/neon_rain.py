#!/usr/bin/env python3
"""Rebuild "Neon Rain Showdown" (a big beat / cyberpunk fight score, D minor, about 110 BPM)
from an analysis of the original recording: the bar grid, section layout, bass line, drum
patterns, riffs and lead figures were measured from separated stems and written out here as
notes. The sounds are this DAW's own synths plus CC0 drum hits, so this is a re-arrangement by
transcription, not a copy of the audio. The original drifts from 108 to 113 BPM; this uses 110.

    daw serve --project projects/neon-rain --port 7892
    python3 examples/neon_rain.py [--url http://127.0.0.1:7892] [--project projects/neon-rain]

Running it again replaces the tracks it made.
"""
import json
import subprocess
import sys

args = sys.argv[1:]
opt = lambda name, default: args[args.index(name) + 1] if name in args else default
URL = opt("--url", "http://127.0.0.1:7892")
PROJECT = opt("--project", "projects/neon-rain")
DAW = opt("--daw", "./target/release/daw")
NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"]
TOTAL_BARS = 97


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


def n16(pitch, bar, idx, len16, vel=100):
    """A note at 16th `idx` (0..15, may be fractional) of absolute 1-based `bar`."""
    ticks = round(idx * 240)
    return (bar, f"{pitch} {{bar}}.{ticks // 960 + 1}.{ticks % 960} t{max(30, round(len16 * 240))} v{max(1, min(127, round(vel)))}")


def line8(bar, row, vel=100, gate=0.85, chord=None, accent=8):
    """Eight 8th-note slots for one bar: a pitch, "." (rest) or "-" (hold the previous note).
    `chord` adds intervals in semitones above each pitch (e.g. [7, 12] for a power chord)."""
    out, slots = [], row.split()
    assert len(slots) == 8, row
    for i, p in enumerate(slots):
        if p in ".-":
            continue
        ln = 1
        while i + ln < 8 and slots[i + ln] == "-":
            ln += 1
        v = vel + (accent if i % 2 == 0 else 0)
        for iv in [0] + (chord or []):
            out.append(n16(name(midi(p) + iv), bar, i * 2, ln * 2 * gate, v - (6 if iv else 0)))
    return out


# ------------------------------------------------------------------ form
# bar -> bass root(s). "D" a whole bar; "Bb/C" half and half.
ROOT = {"D": "D2", "C": "C2", "G": "G1", "Bb": "Bb1", "A": "A1", "Eb": "Eb2"}
TRIAD = {"D": ["D3", "A3", "D4", "F4"], "C": ["C3", "G3", "C4", "E4"], "G": ["G2", "D3", "G3", "Bb3"],
         "Bb": ["Bb2", "F3", "Bb3", "D4"], "A": ["A2", "E3", "A3", "C#4"], "Eb": ["Eb3", "Bb3", "Eb4", "G4"]}
HARMONY = {}
for first, chords in (
        (1, "D D D D C D D D D D D"),                      # slow intro
        (12, "D D D D D D D D"),                           # beat in, four on the floor
        (20, "D D C C G G D D  D D C C G G A A"),          # theme, twice (second time ends on A)
        (36, "D D D Bb/C D D D Bb/C Bb Bb D D Bb Bb D D"),  # riff section
        (52, "G G D D Eb Eb A A A A"),                     # bridge and build
        (62, "D D D D D D D D"),                           # breakdown and fill
        (70, "D D C C G G D D  D D C C G G"),              # theme returns
        (84, "D D D/C Bb/C D/C Bb/C"),                     # stop, then the showdown hits
        (90, "D Bb C/D Bb C/D D D D")):                    # slow ending
    for i, c in enumerate(chords.split()):
        HARMONY[first + i] = c
assert sorted(HARMONY) == list(range(1, TOTAL_BARS + 1))

kick, snare, hats, toms, boom = [], [], [], [], []
bass, riff, lead, stab, pad = [], [], [], [], []

# ------------------------------------------------------------------ drums
K, S, H, OH, CR, TL, TM, TH = 36, 38, 42, 46, 49, 41, 45, 48


def steps(dest, pitch, bar, pattern, vel=100):
    """X accent, x hit, o ghost on a 16-step row."""
    for i, c in enumerate(pattern):
        if c in "Xxo":
            dest.append(n16(pitch, bar, i, 1, {"X": vel + 14, "x": vel, "o": vel - 38}[c]))


def roll(dest, pitch, bar, first, last, v0, v1):
    n = last - first
    for i in range(first, last):
        dest.append(n16(pitch, bar, i, 1, v0 + (v1 - v0) * (i - first) / max(1, n - 1)))


HAT_A = "XoxoXoxoXoxoXoxx"   # busy 16ths under the four-on-the-floor section
HAT_B = "x.x.x.xox.x.x.xo"   # 8ths with pickups, the main groove
HAT_C = "x.xox.x.x.xox.x."


def groove(bar, k, s="....X.......X...", h=HAT_B, crash=False, ohat=None):
    steps(kick, K, bar, k, 104)
    steps(snare, S, bar, s, 104)
    steps(hats, H, bar, h, 82)
    if ohat is not None:
        hats.append(n16(OH, bar, ohat, 2, 84))
    if crash:
        hats.append(n16(CR, bar, 0, 8, 104))


# intro: isolated hits in a big room
snare.append(n16(S, 5, 15, 1, 112))
steps(boom, K, 6, "X.x.x...........", 100)
steps(kick, K, 6, "X.x.x...........", 100)
steps(toms, TL, 7, "...........x.x..", 96); steps(toms, TM, 7, "..............x.", 100); steps(snare, S, 7, "...........x...X", 100)
steps(boom, K, 8, "X...............", 104); steps(kick, K, 8, "Xx..............", 100); hats.append(n16(CR, 8, 0, 8, 96))
steps(snare, S, 11, "...........x.x.X", 98); steps(toms, TM, 11, "............x...", 96); steps(toms, TL, 11, "..............x.", 100)
# beat in
groove(12, "X...X...X...X...", "............X..o", HAT_A, crash=True)
for b in range(13, 19):
    groove(b, "X...X...X...X...", "....X.......X..." if b % 2 else "....X.....o.X..o", HAT_A, ohat=14 if b % 2 == 0 else None)
groove(19, "x...x...x..x....", "....X...x...xxXX", "..xxx.xxxxxx....")
# theme and riff section
V_K, V_K2 = "X.......X.X.....", "X......X..X..X.."
R_K, R_K2 = "X......X..X.....", "X......X..X...Xx"
for b in range(20, 34):
    turn = b in (23, 27, 31)
    groove(b, V_K2 if turn else V_K, "....X..o.oo.XoXX" if turn else "....X.......X...", HAT_C if b % 2 else HAT_B, crash=b in (20, 28), ohat=14 if b % 4 == 1 else None)
steps(kick, K, 33, "..............xX", 100)
steps(kick, K, 34, "X...x...x...x...", 104); hats.append(n16(CR, 34, 0, 8, 100)); roll(snare, S, 34, 2, 16, 52, 88)
steps(kick, K, 35, "x...x...x...x.x.", 104); roll(snare, S, 35, 0, 16, 84, 124); steps(toms, TM, 35, "............x.x.", 104); steps(toms, TL, 35, ".............x.x", 108)
for b in range(36, 52):
    turn = b in (39, 42, 47, 51)
    groove(b, R_K2 if turn else R_K, "....X..o...oXoXx" if turn else "....X.......X...", HAT_B if b % 2 else HAT_C, crash=b in (36, 44), ohat=6 if b % 2 == 0 else None)
steps(kick, K, 43, "Xx.....X......x.", 100)  # (adds the stutter under the stop in bar 43)
for b in range(52, 58):
    turn = b in (53, 55, 57)
    groove(b, V_K2 if turn else V_K, "....X..o...oX.X." if turn else "....X.......X...", HAT_C, crash=b in (52, 56), ohat=14 if b % 2 else None)
# build over A
steps(kick, K, 58, "X...............", 110); hats.append(n16(CR, 58, 0, 8, 108)); steps(hats, H, 58, "....xxxxxxx.x.xx", 70); steps(snare, S, 58, ".......oo.o.x.xx", 84)
roll(snare, S, 59, 0, 16, 50, 84); steps(hats, H, 59, "x.x.x.x.x.x.x.x.", 76)
roll(snare, S, 60, 0, 16, 80, 112); steps(hats, H, 60, "x.x.x.x.x.x.x.x.", 84); steps(kick, K, 60, "..........xxxxxx", 96)
steps(kick, K, 61, "xXXXxXXX..Xx..X.", 104); steps(snare, S, 61, "X.x.X.X.X.X.....", 110); steps(toms, TH, 61, "........x.x.....", 104); steps(toms, TM, 61, "..........xx....", 104); steps(toms, TL, 61, "..............X.", 108)
# breakdown: two big hits, then the fill
for b in (62, 66):
    steps(kick, K, b, "X...............", 110); steps(boom, K, b, "X...............", 104); hats.append(n16(CR, b, 0, 8, 96))
steps(hats, H, 67, "x...x...x.x.....", 60); steps(hats, H, 68, "........x.xxx...", 64); steps(snare, S, 68, "...........o....", 90)
steps(kick, K, 69, "X..X..X..XXX..xx", 106); steps(snare, S, 69, "X..x..x.Xxx.X...", 106); steps(toms, TM, 69, "...x..x..x......", 104); steps(toms, TL, 69, "..........xx..xx", 108); hats.append(n16(CR, 69, 0, 8, 100))
# theme returns, hardest
for b in range(70, 84):
    turn = b in (73, 77, 81, 83)
    k = "X..X..X..X.X...." if b in (81, 83) else (V_K2 if turn else V_K)
    s = "X..X..X.Xx.XXxX." if b == 83 else ("....X..o.oo.XoXX" if turn else "....X.......X...")
    groove(b, k, s, HAT_B if b % 2 else HAT_C, crash=b in (70, 74, 78, 82), ohat=14 if b % 2 == 0 else None)
steps(kick, K, 84, "X...............", 112); steps(boom, K, 84, "X...............", 104); steps(snare, S, 84, "X...............", 104); hats.append(n16(CR, 84, 0, 8, 110))
steps(snare, S, 85, "........x...X...", 96); steps(hats, H, 85, "........x...x...", 70)
groove(86, "X.....X.X.......", "....X.X.X...X...", "x...x...x...x...", crash=True)
groove(87, "X.......X.X...X.", "....X.......X.X.", "x...x...x.x.x.x.")
groove(88, "X.....X.X.....Xx", "....X.X.X...X.Xx", "x...x.x.x...x...", crash=True)
groove(89, "X..X..X..X.X....", "X..xX.X.Xx.XX.XX", "x..xx.x.x..xx.x.")
steps(toms, TM, 89, "...x..x..x......", 100); steps(toms, TL, 89, "...........x..xx", 106)
# ending
steps(kick, K, 90, "X.xx............", 112); steps(boom, K, 90, "X...............", 106); steps(snare, S, 90, "X...............", 106); hats.append(n16(CR, 90, 0, 8, 110))
steps(snare, S, 92, ".x..............", 84)
steps(toms, TM, 93, "...xxx....x.x...", 92); steps(snare, S, 93, "..........x....x", 92); steps(toms, TL, 93, "...............x", 96)
steps(kick, K, 94, "..XxxXxxX.Xxx...", 100); steps(snare, S, 94, "..Xx.x..X.......", 104); steps(toms, TH, 94, "....x.x.........", 100); steps(toms, TM, 94, ".......x..x.....", 100); steps(toms, TL, 94, "...........xx...", 104)
steps(kick, K, 95, "..............XX", 104); steps(snare, S, 95, ".............XXX", 108); steps(toms, TL, 95, ".............xxx", 104)
steps(kick, K, 96, "xX..xx..........", 108); steps(boom, K, 96, "X...............", 110); steps(snare, S, 96, "X...............", 110); hats.append(n16(CR, 96, 0, 8, 112))

# ------------------------------------------------------------------ bass
# The line is a 16th gallop that leaves the downbeat of each beat to the kick: ".xxx" per beat.
# Tails are the chromatic turnarounds heard at the ends of phrases: bar -> [(16th, pitch, len)].
TAILS = {
    12: [(14, "C2", 1)], 13: [(13, "Eb2", 1), (14, "Eb2", 1), (15, "F2", 1)], 14: [(14, "C2", 1)], 15: [(13, "F2", 1), (14, "G2", 1), (15, "Eb2", 1)],
    17: [(14, "C3", 1)], 23: [(14, "Eb2", 1)], 27: [(12, "A2", 1), (13, "F2", 1), (14, "C2", 1), (15, "Eb2", 1)], 31: [(14, "Eb2", 1), (15, "C3", 1)],
    37: [(12, "Eb2", 2), (13, "F2", 1), (14, "Eb2", 1)], 41: [(14, "Eb2", 1), (15, "Eb2", 1)], 45: [(14, "C2", 1), (15, "C2", 1)],
    47: [(13, "C2", 1), (14, "C2", 1), (15, "C2", 1)], 51: [(12, "F2", 1), (13, "F2", 1), (15, "F2", 1)], 55: [(15, "F2", 1)],
    77: [(10, "D3", 1), (12, "F2", 2), (14, "Eb2", 2)], 81: [(14, "D2", 1), (15, "D2", 1)], 89: [(14, "Eb2", 1), (15, "Eb2", 1)],
}
HELD = {58: [("A1", 0, 10), ("A1", 10, 6)], 59: [("A1", 0, 8), ("A2", 8, 8)], 60: [("A2", 0, 5)],
        62: [("D2", 0, 16)], 63: [("D2", 0, 14), ("D3", 14, 2)], 64: [("D2", 0, 16)], 65: [("D2", 0, 2), ("D3", 2, 10), ("F3", 12, 4)],
        66: [("D2", 0, 16)], 67: [("D2", 0, 2), ("D3", 2, 14)], 68: [("D3", 0, 16)],
        69: [("D2", 0, 2), ("D2", 3, 2), ("D2", 6, 2), ("D2", 9, 1), ("D2", 10, 1), ("Eb2", 12, 4)],
        84: [("D2", 0, 15)], 85: [("D2", 0, 2), ("D3", 2, 13)],
        90: [("D2", 0, 12), ("C2", 12, 4)], 91: [("Bb1", 0, 10), ("C2", 10, 6)], 92: [("C2", 0, 3), ("D2", 4, 12)], 93: [("D2", 0, 2), ("Bb1", 2, 10), ("C2", 12, 4)],
        94: [("C2", 0, 8), ("D2", 8, 8)], 95: [("D2", 0, 16)], 96: [("D2", 0, 16)], 97: [("D2", 0, 12)]}
SILENT_FROM = {19: 3, 35: 6, 43: 7}  # the bass drops out at this 16th
for b in range(12, TOTAL_BARS + 1):
    if b in HELD:
        bass += [n16(p, b, i, ln - 0.3, 104) for p, i, ln in HELD[b]]
        if 62 <= b <= 68 or b >= 90:  # the drone sits an octave lower in the quiet sections
            bass += [n16(name(midi(p) - 12), b, i, ln - 0.3, 110) for p, i, ln in HELD[b] if midi(p) < 48]
        continue
    if b == 61:
        continue
    halves = HARMONY[b].split("/") * (1 if "/" in HARMONY[b] else 2)
    if b == 87:
        halves = ["Bb", "G"]  # Bb, G, then C on the last beat
    tail = TAILS.get(b, [])
    taken = {i for i, _, ln in tail for i in range(i, i + ln)}
    for i in range(16):
        if i in taken or i >= SILENT_FROM.get(b, 99):
            continue
        root = ROOT["C" if (b == 87 and i >= 12) else halves[i // 8]]
        if i % 4 == 0:
            if i % 8 == 0:  # a short stab with the kick; the gallop does the rest
                bass.append(n16(root, b, i, 0.8, 100))
            continue
        bass.append(n16(root, b, i, 1.5 if i % 4 == 3 else 0.85, 104 if i % 4 == 3 else 94))
    bass += [n16(p, b, i, ln * 0.9, 102) for i, p, ln in tail]

# ------------------------------------------------------------------ riff (distorted, power chords)
P5 = [7, 12]
CHUG = "x.xxx.x.x.xxx.x."
for b, pat, p, v in ((4, "xxxxxxxxxxxxxxxx", "D2", 70), (5, "x.xxxxxxxxxx.xxx", "D2", 80), (7, "xxxxxxxxxx......", "D2", 88), (8, "..xxxxx.x.x.x.xx", "D2", 92), (9, "xxxxxxxxx.xx.xxx", "D2", 96)):
    for i, c in enumerate(pat):
        if c == "x":
            riff.append(n16(p, b, i, 0.7, v + (10 if i % 4 == 0 else 0)))
            riff.append(n16(name(midi(p) + 12), b, i, 0.7, v - 8))
riff += [n16(p, 6, 6, 9.5, 96) for p in ("D2", "A2", "D3")] + [n16(p, 10, 0, 5, 90) for p in ("D2", "A2", "D3")]
for b in (16, 17, 18):
    for i, c in enumerate(CHUG):
        if c == "x":
            riff.append(n16("D2", b, i, 0.7, 86 + (12 if i % 4 == 0 else 0))); riff.append(n16("A2", b, i, 0.7, 78))
riff += line8(19, "D2 - - - D2 D2 . .", 96, chord=P5)
RIFFS = {
    26: "D2 . . D2 - . D2 .", 27: "D2 D2 . . . . . .", 28: "D2 D2 D2 D2 D2 D2 . .",
    31: "C2 . C2 - C2 C2 C2 .", 32: "G1 G1 . G2 G2 - G2 .", 34: "A1 A1 A1 A1 A1 A1 A1 A1", 35: "A1 A1 A1 A1 A1 A1 A1 A1",
    36: "D2 D2 C2 - . . D2 D2", 37: "D2 - C2 - . D2 . .", 38: "D2 D2 D2 - . D2 . D2", 39: "Bb1 - . Bb1 C2 - C2 -",
    40: "D2 D2 D2 . D2 - D2 D2", 41: "D2 D2 . . D2 D2 . Eb2", 42: "D2 D2 - - D2 C2 D2 D2", 43: ". Bb1 Bb1 - C2 - C2 -",
    44: "Bb1 - - - - - - -", 45: "Bb1 - - - - - C2 -", 46: "D2 - - - - - - -", 47: "D2 - - - - - C2 -",
    48: "Bb1 - - - - - - -", 49: "Bb1 - - - - - - -", 50: "D2 - - D2 - . . .", 51: "D2 - - - - - F2 -",
    54: ". . . . . D2 . D2", 55: "D2 D2 D2 D2 - - . .", 56: "Eb2 Eb2 Eb2 - Eb2 - - -", 57: "Eb2 Eb2 Eb2 - . . Eb2 .",
    58: "A1 - - - A1 A1 - .", 59: "A1 A1 A1 A1 - - . A1", 60: "A1 A1 A1 A1 - A1 A1 -", 61: "A1 . A1 . . . . .",
    62: "D2 - - - - - - -", 64: "D2 - - - - - D2 -", 67: "D2 D2 D2 . D2 D2 . .", 68: "D2 D2 . D2 - D2 . D2",
    70: "D2 D2 . D2 D2 . D2 D2", 71: "D2 D2 . D2 D2 . D2 .", 72: "C2 C2 . C2 C2 . C2 C2", 73: "C2 C2 . C2 C2 . C2 .",
    74: "G1 G1 . G1 G1 . G1 G1", 75: "G1 G1 . G1 G1 . G1 .", 76: "D2 D2 . D2 D2 D2 D2 D2", 77: "D2 . D2 D2 . . . .",
    78: "D2 D2 D2 - . D2 D2 D2", 79: "D2 - D2 D2 - D2 D2 D2", 80: "C2 C2 . C2 C2 . C2 G2", 81: "C2 C2 - C2 - C2 . .",
    82: "G1 G1 . G1 G1 . G1 G1", 83: "G1 G1 . G1 G1 . G1 .", 84: "D2 - - D2 D2 D2 . .", 85: "D2 D2 D2 - . . . .",
    86: "D2 D2 - . C2 - - .", 87: "Bb1 - - . G1 - C2 -", 88: "D2 D2 - D2 C2 - - .", 89: "Bb1 Bb1 - . C2 - Eb2 -",
    90: "D2 - - - - - C2 -", 91: "Bb1 - - - - C2 - -", 92: "C2 - D2 - - - - -", 93: "D2 Bb1 - - - - C2 -", 94: "C2 - - - D2 - - -",
    95: "D2 - - - - - - -", 96: "D2 - - - - - - -",
}
for b, row in RIFFS.items():
    riff += line8(b, row, 98 if b >= 70 else 92, chord=P5, gate=0.9 if "-" in row else 0.7)

# ------------------------------------------------------------------ lead (the screaming top line)
LEADS = {
    28: ". . A4 A4 . . A3 .", 29: "A3 . . A4 D5 E5 F5 A5", 30: "- . G5 E5 C5 C5 C5 C5", 31: "E4 - . C4 C5 C4 . .",
    32: ". . Bb4 - . . G4 .", 33: ". . Bb4 D5 C5 C5 C5 G5", 34: "- D5 A4 A4 A4 A4 A4 A4", 35: "A4 C#5 A4 C#5 C#5 E5 A4 A5",
    39: ". Bb4 Bb4 D5 . C5 C5 -", 43: ". . D5 D5 C5 C5 C5 .",
    44: "D5 D5 D5 D5 D5 D5 D5 D5", 45: "D5 D5 D5 D5 E5 E5 F5 Bb5", 46: "A5 A5 A4 D5 D5 - C#5 A4", 47: "A4 - A4 A4 A4 A4 A4 A4",
    48: ". . . D5 D5 D5 D5 D5", 49: "D5 D5 C5 C5 - A4 A4 .", 50: "G4 - G4 A4 A4 A4 - A4", 51: "A4 A4 A4 A4 A4 A4 A4 C5",
    52: "Bb4 Bb4 Bb4 Bb4 Bb4 . Bb4 .", 53: "Bb4 Bb4 Bb4 Bb4 Bb4 . C5 Bb4", 54: ". A4 A4 A4 A4 A4 A4 A4", 55: "A4 A4 - A4 A4 . . .",
    70: "A5 A5 A4 A5 - - - A5", 71: "A5 - A4 A4 - A4 A4 A4", 72: "G4 . E5 E5 E5 E5 E5 E5", 73: "E5 E5 E5 E5 E5 E5 E5 .",
    74: "Bb4 Bb4 Bb4 Bb4 Bb4 Bb4 Bb4 Bb4", 75: "Bb4 Bb4 Bb4 - Bb4 Bb4 A5 -", 76: "A5 - A5 A5 A5 . . .", 77: "F5 A4 A4 . . . . .",
    78: ". . A4 A4 A3 F4 A4 E4", 79: "A4 - A4 - A4 A3 A4 A3", 80: ". . C4 C4 E4 C4 C4 E4", 81: "C4 C4 - C4 C4 E4 E4 C5",
    82: ". Bb4 Bb4 Bb4 Bb4 A4 Bb4 A4", 83: "Bb4 Bb4 Bb4 Bb4 Bb4 Bb4 Bb3 -",
    86: ". . A4 A4 D4 A4 A4 A4", 87: ". A4 A4 A4 . A4 - Bb4", 88: ". . . . . . A4 .", 89: "Bb3 A4 A4 A4 A4 C5 C4 Bb4",
}
for b, row in LEADS.items():
    lead += line8(b, row, 100, gate=0.92)

# ------------------------------------------------------------------ stab (the bright sequenced synth)
STABS = {
    2: ". . D5 D5 F5 F5 A5 -", 3: "- A5 D6 A5 A5 A5 F6 A5", 4: ". D5 . . . . D5 D5", 6: "D5 D5 A5 - D5 . A4 F4",
    7: "A4 A4 A4 A4 - D5 Bb4 .", 8: ". . . D5 A4 D5 E5 A3", 9: "G5 D5 D5 A4 G5 - C5 E4", 10: "C4 D5 G5 D4 G4 A4 - A4", 11: "A3 D5 A3 A3 D5 A4 . .",
    16: ". A4 D5 D5 . . D5 .", 19: ". . . A4 . A4 . .",
    20: "A4 D5 D5 A4 A4 A4 A4 A4", 21: "A4 D5 D5 D5 D5 - A4 D5", 22: "- F5 E5 C5 C5 C5 C5 C5", 23: "- C5 C5 C5 C5 C4 C5 -",
    24: ". . Bb4 Bb4 Bb4 - Bb4 -", 25: "Bb4 Bb4 - D4 D5 - D5 G5", 26: "D5 D5 D5 . D5 D5 . D5", 27: ". . . . A4 . A3 .",
    28: ". . D5 . . F4 A4 A4", 29: "A4 . . D4 A4 A4 A4 -", 30: "A5 . . E5 C5 C5 - C5", 31: "E4 C5 - C5 - C5 - G4",
    32: ". G5 - . G5 G4 G4 G5", 33: "D5 G4 - D5 D5 - G4 .", 34: ". D5 A5 D5 D5 . D5 D5", 35: "- . A3 A4 C#5 E4 E4 A4",
    39: ". F4 F5 . G4 - G4 G4", 43: ". . . . . G4 C4 C4", 44: "Bb3 Bb3 Bb3 . . . . .", 45: ". . Bb3 Bb3 . . F4 -",
    46: ". D5 D5 D5 . . . .", 47: ". D5 . . A4 . C4 -", 48: "Bb3 Bb3 . . D5 - . Bb3", 49: "F5 Bb3 D5 D5 - F5 D5 F4",
    50: "A4 A4 . A4 D4 - . .", 51: "D5 D4 . . . . . C4",
    52: "D5 . A4 D4 D5 A4 D4 D5", 53: "D5 Bb4 D4 D5 Bb4 C5 - Bb4", 54: ". A4 - A4 - D5 A4 A4", 55: "A4 A4 A4 A4 A4 G4 E4 A4",
    56: "G4 Bb4 C5 Bb4 - C5 D5 C5", 57: "G5 Bb4 C5 Bb4 Bb4 Bb4 F4 C5",
    58: ". A4 A4 A4 A4 A3 A4 A4", 59: "E4 A4 A4 E5 E4 A4 E4 A4", 60: "A4 E4 A4 A4 E4 A4 - A4", 61: "E4 A4 A4 A4 . . . .",
    62: ". D4 A4 D4 G4 D4 Bb4 D4", 63: "A4 - A4 A4 G4 F4 C5 C5", 64: "D5 D5 A4 F5 G5 D5 Bb4 D4", 65: "A4 A4 D5 - C5 A4 C5 A4",
    66: "- . A4 A4 A4 A4 Bb4 D5", 67: "A4 A4 A4 - A4 A4 C5 C5", 68: "D5 A4 F5 . G5 . D5 -",
    70: ". . D5 D5 D5 - . D5", 71: "- - D5 A4 D5 D5 - D5", 73: ". E5 E5 - . E5 . .", 76: ". . . . . D5 A4 D5", 77: "D5 A4 D5 D5 . . . .",
    78: "A4 A4 A4 A4 A4 . A4 A4", 79: "A4 A4 A4 A4 - A4 A4 A4", 80: "C5 C5 G5 G4 E5 C5 C5 E4", 81: "C5 C4 G4 E4 G4 G4 A4 C5",
    82: "- . Bb4 Bb4 G5 A4 Bb4 D4", 83: ". . D4 Bb4 . D4 . .", 84: "A3 . A3 A3 . C5 C5 -", 85: "C5 C5 D4 D4 A4 C5 A4 C4",
    86: ". . . D5 C4 C5 - C5", 87: "Bb3 Bb3 D5 - . D4 C5 .", 88: ". D5 A4 A4 - A4 A4 A5", 89: "- A5 D5 D5 - D5 C4 C5",
    90: "A4 A4 D5 A4 A4 A4 - D4", 91: "- D4 D5 - A5 - C5 C5", 92: "C6 - A4 - - G5 C5 C4", 93: "C5 - Bb4 F4 Bb4 F4 - C5", 94: "- E5 C5 E5 . . . .",
}
for b, row in STABS.items():
    stab += line8(b, row, 92, gate=0.8)
# bar 5: the C chord hammered in 16ths
for i in range(16):
    stab += [n16(p, 5, i, 0.8, 88 + (8 if i % 4 == 0 else 0)) for p in (("C5", "G5") if i % 4 != 3 else ("C5", "E5"))]

# ------------------------------------------------------------------ pad
PAD_BARS = list(range(1, 12)) + list(range(20, 36)) + list(range(44, 69)) + list(range(84, 98))
for b in PAD_BARS:
    parts = HARMONY[b].split("/")
    for hi, c in enumerate(parts):
        ln = 16 / len(parts)
        pad += [n16(p, b, hi * ln, ln - 0.2, 80) for p in TRIAD[c]]


SECTIONS = [("intro", 1), ("beat in", 12), ("theme 1", 20), ("theme 2", 28), ("riff", 36), ("riff lead", 44), ("bridge", 52), ("build", 58),
            ("breakdown", 62), ("theme 3", 70), ("theme 4", 78), ("showdown", 84), ("ending", 90), ("end", TOTAL_BARS + 1)]
PARTS = {"kick": kick, "snare": snare, "hats": hats, "toms": toms, "boom": boom, "bass": bass, "riff": riff, "lead": lead, "stab": stab, "pad": pad}


def clips(track, notes, name_prefix="", transpose=0):
    """add_clip commands for one track: `notes` cut into one clip per section. `transpose`
    shifts every pitch by that many semitones (for layers that sound in another octave)."""
    def shift(text):
        pitch, rest = text.split(" ", 1)
        return f"{name(midi(pitch) + transpose)} {rest}" if transpose and not pitch.isdigit() else text
    out = []
    for (sec, start), (_, end) in zip(SECTIONS, SECTIONS[1:]):
        inside = [shift(text).format(bar=b - start + 1) for b, text in notes if start <= b < end]
        if inside:
            out.append({"cmd": "add_clip", "track": track, "name": name_prefix + sec, "start": f"{start}.1.0", "length": f"{end - start}b", "notes": "; ".join(inside)})
    return out


def main():
    # ------------------------------------------------------------------ session
    TRACKS = ["kick", "snare", "hats", "toms", "boom", "bass", "riff", "lead", "stab", "pad", "drum-room", "space"]
    for t in TRACKS:  # a re-run starts clean
        call("apply", {"label": "reset", "commands": [{"cmd": "remove_track", "track": t}]}, check=False)
    for d in ("master/eq", "master/compressor", "master/limiter"):
        call("apply", {"label": "reset", "commands": [{"cmd": "remove_device", "device": d}]}, check=False)

    D = "samples/drums/"
    one = lambda path, note, gain=0: {"path": D + path, "root": note, "lo": note, "hi": note, "gain_db": gain}
    shot = {"one_shot": "on"}
    apply("session", [
        {"cmd": "set_project", "name": "Neon Rain Showdown (reconstruction)", "tempo": 110, "length": f"{TOTAL_BARS}b"},
        {"cmd": "add_track", "name": "Drum Room", "kind": "bus", "volume_db": -9, "color": "#8888aa"},
        {"cmd": "add_track", "name": "Space", "kind": "bus", "volume_db": -8, "color": "#666699"},
        {"cmd": "add_track", "name": "Kick", "instrument": "sampler", "zones": [one("kick.wav", K)], "params": shot, "volume_db": -9, "color": "#ff5fa2"},
        {"cmd": "add_track", "name": "Snare", "instrument": "sampler", "zones": [one("snare.wav", S)], "params": shot, "volume_db": -11, "color": "#ffb347"},
        {"cmd": "add_track", "name": "Hats", "instrument": "sampler", "zones": [one("hat.wav", H), one("ohat.wav", OH, -6), one("crash.wav", CR, -5)], "params": shot, "volume_db": -17, "pan": 0.12, "color": "#ffe66d"},
        {"cmd": "add_track", "name": "Toms", "instrument": "sampler", "zones": [one("tomlo.wav", TL), one("tommid.wav", TM), one("tomhi.wav", TH)], "params": shot, "volume_db": -13, "pan": -0.1, "color": "#ff8c5a"},
        {"cmd": "add_track", "name": "Boom", "instrument": "sampler", "zones": [one("boom.wav", K)], "params": shot, "volume_db": -8, "color": "#b04a7a"},
        {"cmd": "add_track", "name": "Bass", "preset": "saw_bass", "volume_db": -5, "color": "#5fd4ff",
         "params": {"cutoff": 800, "env_amount": 36, "f_decay": 0.16, "resonance": 0.3, "sub_level": 0.3, "osc2_octave": 1, "osc2_level": 0.45, "release": 0.05, "decay": 0.25, "sustain": 0.8}},
        {"cmd": "add_track", "name": "Riff", "volume_db": -3, "pan": -0.15, "color": "#5fffb0",
         "params": {"osc1_wave": "saw", "osc2_wave": "square", "osc2_level": 0.6, "osc2_fine": 8, "pulse_width": 0.35, "unison": 2, "detune": 9, "spread": 0.5,
                    "filter_slope": "24", "cutoff": 3200, "resonance": 0.15, "env_amount": 22, "f_decay": 0.12, "f_sustain": 0.5, "attack": 0.002, "decay": 0.2, "sustain": 0.8, "release": 0.05, "vel_sens": 0.5}},
        {"cmd": "add_track", "name": "Lead", "volume_db": -7, "pan": 0.18, "color": "#ff6b6b",
         "params": {"osc1_wave": "saw", "osc2_wave": "saw", "osc2_level": 0.8, "osc2_fine": 12, "unison": 3, "detune": 14, "spread": 0.6, "filter_slope": "24", "cutoff": 7000, "resonance": 0.3,
                    "env_amount": 18, "f_decay": 0.3, "f_sustain": 0.6, "attack": 0.004, "decay": 0.3, "sustain": 0.85, "release": 0.12, "mono": "on", "glide": 0.035, "lfo_rate": 5.6, "lfo_pitch": 0.12, "vel_sens": 0.3}},
        {"cmd": "add_track", "name": "Stab", "preset": "pluck", "volume_db": -11, "pan": -0.2, "color": "#4ecdc4",
         "params": {"cutoff": 1400, "env_amount": 50, "f_decay": 0.16, "decay": 0.35, "sustain": 0.15, "release": 0.2, "resonance": 0.3, "osc2_octave": 1, "osc2_level": 0.35}},
        {"cmd": "add_track", "name": "Pad", "preset": "analog_pad", "volume_db": -21, "color": "#9d7bff", "params": {"cutoff": 900, "attack": 0.4, "release": 1.4}},
        # effects
        {"cmd": "add_device", "track": "drum-room", "kind": "reverb", "params": {"mix": 1.0, "size": 0.7, "decay": 0.9, "predelay": 12, "damping": 0.25, "low_cut": 200}},
        {"cmd": "add_device", "track": "drum-room", "kind": "compressor", "params": {"threshold": -30, "ratio": 8, "attack": 1, "release": 60, "makeup": 6}},
        {"cmd": "add_device", "track": "space", "kind": "reverb", "preset": "hall", "params": {"mix": 1.0, "decay": 3.8, "low_cut": 300}},
        {"cmd": "add_device", "track": "kick", "kind": "eq", "params": {"hp_freq": 35, "low_freq": 70, "low_gain": 0, "mid1_freq": 350, "mid1_gain": -3, "mid2_freq": 3500, "mid2_gain": 3}},
        {"cmd": "add_device", "track": "kick", "kind": "saturator", "params": {"drive": 5, "mode": "tube"}},
        {"cmd": "add_device", "track": "snare", "kind": "eq", "params": {"hp_freq": 110, "mid1_freq": 300, "mid1_gain": -3, "mid2_freq": 1800, "mid2_gain": 3, "high_freq": 6000, "high_gain": 2}},
        {"cmd": "add_device", "track": "snare", "kind": "saturator", "params": {"drive": 6, "mode": "tube", "output": -2}},
        {"cmd": "add_device", "track": "hats", "kind": "eq", "params": {"hp_freq": 400}},
        {"cmd": "add_device", "track": "boom", "kind": "reverb", "preset": "hall", "params": {"mix": 0.45, "decay": 3.2}},
        {"cmd": "add_device", "track": "bass", "kind": "saturator", "params": {"drive": 9, "mode": "tube", "output": -4}},
        {"cmd": "add_device", "track": "bass", "kind": "compressor", "sidechain": "kick", "params": {"threshold": -30, "ratio": 5, "attack": 1, "release": 80}},
        {"cmd": "add_device", "track": "bass", "kind": "eq", "params": {"hp_freq": 28, "low_freq": 80, "low_gain": -2, "mid1_freq": 300, "mid1_gain": -3, "mid2_freq": 1200, "mid2_gain": 4}},
        {"cmd": "add_device", "track": "riff", "kind": "saturator", "params": {"drive": 22, "mode": "hard", "output": -9}},
        {"cmd": "add_device", "track": "riff", "kind": "eq", "params": {"hp_freq": 110, "mid1_freq": 350, "mid1_gain": -4, "mid2_freq": 2800, "mid2_gain": 5, "lp_freq": 7500}},
        {"cmd": "add_device", "track": "riff", "kind": "chorus", "params": {"rate": 0.4, "depth": 0.3, "mix": 0.25}},
        {"cmd": "add_device", "track": "lead", "kind": "saturator", "params": {"drive": 14, "mode": "tanh", "output": -6}},
        {"cmd": "add_device", "track": "lead", "kind": "eq", "params": {"hp_freq": 250, "mid2_freq": 2800, "mid2_gain": 2}},
        {"cmd": "add_device", "track": "lead", "kind": "delay", "params": {"sync": "1/8.", "feedback": 0.3, "mix": 0.2, "high_cut": 4500}},
        {"cmd": "add_device", "track": "stab", "kind": "delay", "params": {"sync": "1/8.", "feedback": 0.35, "mix": 0.22, "high_cut": 5000}},
        {"cmd": "add_device", "track": "stab", "kind": "eq", "params": {"hp_freq": 220}},
        {"cmd": "add_device", "track": "pad", "kind": "chorus", "params": {"rate": 0.3, "depth": 0.4, "mix": 0.3}},
        {"cmd": "add_device", "track": "pad", "kind": "eq", "params": {"hp_freq": 450, "mid1_freq": 500, "mid1_gain": -4, "mid2_freq": 2000, "mid2_gain": 3}},
        {"cmd": "set_send", "track": "snare", "target": "drum-room", "gain_db": -3},
        {"cmd": "set_send", "track": "toms", "target": "drum-room", "gain_db": -6},
        {"cmd": "set_send", "track": "kick", "target": "drum-room", "gain_db": -16},
        {"cmd": "set_send", "track": "lead", "target": "space", "gain_db": -10},
        {"cmd": "set_send", "track": "stab", "target": "space", "gain_db": -9},
        {"cmd": "set_send", "track": "pad", "target": "space", "gain_db": -10},
        {"cmd": "set_send", "track": "riff", "target": "space", "gain_db": -18},
        {"cmd": "set_send", "track": "snare", "target": "space", "gain_db": -20},
        {"cmd": "add_device", "track": "master", "kind": "eq", "params": {"hp_freq": 24, "mid1_freq": 320, "mid1_gain": -4, "mid1_q": 0.8, "mid2_freq": 3500, "mid2_gain": 4.5, "mid2_q": 0.6, "high_freq": 8000, "high_gain": 1.0}},
        {"cmd": "add_device", "track": "master", "kind": "compressor", "preset": "glue"},
        {"cmd": "add_device", "track": "master", "kind": "limiter", "params": {"gain": 4.0, "ceiling": -1.0, "release": 120}},
    ])

    # ------------------------------------------------------------------ arrangement
    apply("arrangement", [c for track, notes in PARTS.items() for c in clips(track, notes)])

    # ------------------------------------------------------------------ dynamics
    bp = lambda b: f"{b}.1.0"
    apply("automation", [
        # the intro fades in out of the dark, and the riff opens up as it does
        {"cmd": "set_automation", "track": "riff", "target": "riff/synth:cutoff", "points": [[bp(1), 500], [bp(4), 500], [bp(10), 3200], [bp(62), 3200], ["62.1.1", 900], [bp(69), 2600], [bp(70), 3600]]},
        {"cmd": "set_automation", "track": "stab", "target": "stab/synth:cutoff", "points": [[bp(1), 500], [bp(6), 1400], [bp(58), 1400], [bp(62), 3000], ["62.1.1", 1000], [bp(69), 1800], [bp(70), 1500], [bp(90), 1500], [bp(96), 600]]},
        {"cmd": "set_automation", "track": "pad", "target": "volume", "points": [[bp(1), -28], [bp(3), -14], [bp(11), -14], [bp(20), -23], [bp(62), -23], ["62.1.1", -15], [bp(69), -15], [bp(70), -23], [bp(84), -23], [bp(90), -16], [bp(97), -16]]},
        {"cmd": "set_automation", "track": "stab", "target": "volume", "points": [[bp(1), -16], [bp(3), -5.5], [bp(11), -5.5], [bp(12), -11], [bp(62), -11], ["62.1.1", -8], [bp(69), -8], [bp(70), -12], [bp(90), -12], ["90.1.1", -9], [bp(97), -9]]},
        {"cmd": "set_automation", "track": "pad", "target": "pad/synth:cutoff", "points": [[bp(1), 800], [bp(11), 2200], [bp(20), 1800], [bp(58), 1800], [bp(62), 4000], ["62.1.1", 1500], [bp(69), 3000], [bp(70), 1800], [bp(90), 2500], [bp(97), 800]]},
    ])
    print(call("get_project").splitlines()[0])


if __name__ == "__main__":
    main()
