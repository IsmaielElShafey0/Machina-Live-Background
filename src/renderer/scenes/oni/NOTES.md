# Oni implementation notes

## Requests to manager

No outstanding shared changes are requested.

### Resolved by manager: clamp the shared frame delta at its lower bound

The previous session found that `src/renderer/main.js` computed the frame step as
`Math.min(0.1, (now - clock.last) / 1000)`. A requestAnimationFrame timestamp
that precedes the last clock sample can therefore produce a negative step.
The manager has changed the shared calculation to
`Math.max(0, Math.min(0.1, (now - clock.last) / 1000))`.
No shared files were changed for Oni.

This matters because a negative step makes the audio attack followers amplify
instead of damp. The resulting bass value can inject enormous momentum into
the performer's nod spring. A read-only Node reproduction using the actual
shared AudioEngine and Performer, with one initial `dt = -0.4` followed by
ordinary `1 / 60` steps, produced:

| Sample | Bass | Nod |
| --- | ---: | ---: |
| Initial negative step | -5.38e19 | 1.63e20 |
| Animation time 1.1 s | recovered | 9.56e15 |
| Animation time about 2.0 s | recovered | 7.29e13 |
| Animation time about 3.4 s | recovered | 3.32e8 |

The initial Oni captures showed an inverted head and erratic shoulders,
consistent with that failure. The negative delta was reproduced in isolation;
the original capture did not log its frame delta, so the precise triggering
timestamp in that run was not directly observed.

`signals.js` provides an allocation-free local defensive boundary for the
performer fields. Valid signals are preserved; abnormal signals use safe
audio, idle, or standby fallbacks. In particular, an invalid nod becomes a
small beat-driven movement instead of remaining pinned at an extreme angle.
This protects Oni's rig without mutating the shared performer. It does not
repair the shared audio engine or post-processing inputs.

The manager also changed `perf.beatHit` to compare the kick counter. Oni passes
that boolean through unchanged, using it once for petals and once for the
separate bell-wave effect. There is no local beat detector or duplicate kick
trigger. The retained safe-signal boundary is harmless with valid shared input;
the rig verifier now injects invalid values directly instead of requiring the
old shared startup failure to reproduce.

## Snapshot timing and comparisons

Snapshots capture on the first rendered frame after the requested `--at`
threshold. Frame pacing can vary under parallel snapshot work, and the shared
performer uses randomized blink and glance timings. Separate captures at the
same requested time are therefore not guaranteed to have identical poses or
reported frame costs. Forced `close,open` and `close,closed` views are the
reliable mouth endpoints; several animation times are needed to judge motion.

## Finishing-pass review

The mouth has a sealed, near-black red bowl and matte dark-red gums and tongue.
After the manager found the previous broad cyan reflection read as a pale
sphere, the reflection was restricted to a tiny central patch and the flame
was strengthened. The tongue and gums no longer emit cyan or pick up glossy
environment highlights. Open-mouth text maps now show dark sides around one
bright central flame. The hair has ten individually swaying clumps with split,
tapered tips, curved paths and asymmetric lengths.

All finishing-pass review is text-only (snapshot brightness maps, image summary
numbers, renderer logs, code and CPU geometry checks). No image was viewed.
The manager confirmed the improved hair and the rest of the full shot.
Only the corrected mouth needs renewed visual confirmation. The three affected
deliverables (mouth-open, mouth-closed and full) were refreshed for this review.
