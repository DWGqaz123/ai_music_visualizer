# Scene format, version 1: music connections

Version 1 is version 0 ([scene-v0.schema.json](scene-v0.schema.json)) plus one optional field on every element:
`drive`, a list of **music connections**. Each connection takes one music source, shapes it, and drives one
property of the element. The schema is [scene-v1.schema.json](scene-v1.schema.json); an example is
[examples/music-connections.soundscape.json](examples/music-connections.soundscape.json).

A player that reads version 1 also reads version 0. A file only needs version 1 when an element has a `drive`;
the workbench writes version 0 otherwise, so older players can still open it. Older players reject a version 1
file and ask the user to update the player.

## A connection

```json
{
  "target": "brightness",
  "source": { "signal": "vocals.envFast" },
  "smooth": 0,
  "range": "auto",
  "curve": "perceived",
  "out": [0.3, 1.5]
}
```

An element has at most 4 connections, and at most one per target.

### Targets

| `target` | Elements | What it drives | Workbench default `out` | Allowed `out` |
| --- | --- | --- | --- | --- |
| `brightness` | all | multiplies the element's `gain` (event beams: their default 0.55) | 0.3 → 1.5 | 0–3 |
| `thickness` | `harmonic-ring` | `tube` | 0.008 → 0.026 | 0–0.1 |
| `ripple` | `harmonic-ring` | all six `harmonics` | 0 → 0.6 | 0–1.5 |

`thickness` and `ripple` replace the ring's own `tube` and `harmonics`.

### Sources

| `source` | Value | Range `auto` |
| --- | --- | --- |
| `{ "signal": "<name>" }` | any signal of the signal table (loudness, pitch, timbre, …) | 0–1; `vocals.pitch` and `vocals2.pitch`: the song's reference pitch ± 12 semitones; `saxophone.pitch`: MIDI 48–84 |
| `{ "bands": [lo, hi] }` | the loudest bass spectrum band from `lo` to `hi` (0–23; band k covers MIDI 24 + 2k to 26 + 2k) | 0–1 |
| `{ "events": "<name>", "attack": 0.01, "decay": 0.3 }` | hits (`drums.<piece>.onsets`, `drums.onsets`, `guitar.onsets`): each hit is min(1, strength) × a linear attack and an exponential decay (seconds); the hits are summed and capped at 1 | 0–1 |
| `{ "phase": "beat" }` or `"bar"` | the fractional part of the beat or bar position: 0 → 1 over each beat or bar | 0–1 |

A source that the song does not have (for example one that needs the deep analysis) reads as its default
value, as signals do in version 0. Attack is 0.001–2 s and decay 0.01–10 s.

### Shaping, in order

1. `smooth` (0–2 s, default 0): the `smooth` operation of version 0.
2. `range`: `"auto"` (default) or `[lo, hi]`. The input is mapped from `lo..hi` to 0..1 and clipped.
3. `curve`: `"perceived"` puts the value through the brightness curve (`perceive`); `"linear"` does not.
   When absent: `perceived` for `brightness`, `linear` otherwise.
4. `out`: `[from, to]`, the property's value at 0 and at 1. `from > to` reverses the direction.

## How a player reads it

At load, each connection becomes the version 0 expression it stands for, and the player evaluates that as
usual. In terms of version 0 operations, a connection is

```
map(perceive?(map_or_clamp(smooth?(source), range)), 0, 1, from, to)
```

and `brightness` becomes `gain = mul(<the element's gain>, <that>)`. Hits and phases need two internal
operations that files may not use directly (`envelope`, `fract`). Both are pure functions of song time, so
seeking gives the same picture as playing. The compiled expression is subject to the same node and depth limits
as any version 0 value.

The file keeps the connections rather than the expressions so that the workbench can read them back and show
them as connections.
