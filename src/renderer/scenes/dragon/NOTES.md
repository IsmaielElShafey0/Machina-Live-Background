# Draco finishing notes

## Requests to manager

No shared-code changes are requested by this finishing pass.

- The manager has fixed the negative startup delta in `main.js`. Draco now skips non-positive/non-finite delta frames without resetting shared audio or Performer state; resetting on a legitimate zero-delta frame would undo that fix.
- The manager has fixed `perf.beatHit` to follow `audio.beatCount`. Draco's local shockwaves now use that event. Nostril puffs and wake particles already use event/rising-edge triggers.
- Historical snapshot cache-access failures were a host issue. The finishing captures do not contain those failures.

## Review findings addressed

1. Full camera moved closer and aimed higher so the chest continues through the bottom edge. Wider key/rim cones, stronger lights and a stronger underlight reveal the chest and wing shoulders.
2. Alternating pale metal/dark ventral neck plates now use one satin armor material. Repeated fine chevron seams identify the overlapping rows.
3. Existing wing and cheek membranes now have restrained palette-colored emission, with bass/beat movement and standby dimming. No extra membrane geometry or particle layer was added.
4. Final PNGs and their measured performance are recorded in README.

## Text-only verification

No images were viewed in this session. The snapshot tool's brightness maps, luma/clipping/black percentages, RGB means, renderer logs and geometry/material code were used. The full working capture changed from luma 11 / black 81.9% to luma 32 / black 54.4%, with 0.0% clipped pixels. Open/closed closeups have different central mouth silhouettes. At `--view=sleep --at=7`, luma drops to 10. Frost and Void have distinct RGB means; working clipping is at most 0.1%.

The manager still needs to judge the images visually, including neck pattern readability and membrane subtlety. Live cursor behavior, real system audio, live palette switching and the full sleep-to-wake transition were checked in code but were not interactively exercised. The shared post shader emits ANGLE warning X3577 (`isnan` optimization); it is a warning, not a renderer error or shader compilation failure.

Working captures and final logs are under `shots/dragon/work/`. Earlier session artifacts that were loose in `shots/dragon/` were preserved under `work/legacy/`; only the final seven PNGs remain at the top level.
