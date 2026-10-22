# Requests to manager

No outstanding shared-code change requests.

The manager has resolved both earlier requests: frame delta is clamped to 0..0.1 seconds and shared `perf.beatHit` follows `audio.beatCount`. The local bounded-time fallback and count checks remain defensive. Each effect uses one combined OR condition, so the shared fix does not produce a second burst for the same kick; waves also have a 0.20-second gate. No fallback-recovery message appeared in the finishing captures.

The snapshot log still contains the shared ANGLE X3577 warning about an unnecessary `isnan()` check. It is a compiler warning, not a shader compilation failure or renderer error. No shared code was edited.

## Finishing review

- Right altar has four smaller candles. The manager found the first recessed placement hidden by the jacket; the follow-up brings them forward and lowers them beside the narrower lower torso. Associated plinths, offerings and light moved with them. `balance01-corner.jpg` shows a visible lower-right cluster while leaving the status corner dark. Flame centers project to x=0.695–0.714 at 16:9; visible solid geometry ends at x=0.726 (x=0.748 at minimum aspect 1.62), before the status region at x=0.75. Wax height/radius are 48%/76% of the matching left-side style, with shared flicker.
- Flower petals and small beads use 10x6 sphere segments instead of 12x8. Skull relief, crown flower count, tooth geometry and jaw rig are unchanged.
- Final captures and feature/performance documentation are in `README.md`; text logs are under `shots/calavera/work/`.
- Images were not opened in this session. Fine visual judgment remains with the manager, as requested.
