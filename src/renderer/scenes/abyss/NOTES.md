# Requests to manager

- No shared code change is requested. The manager has fixed startup delta clamping and kick detection. Abyss retains harmless pose bounds; sonar rings and bubble bursts each consume `perf.beatHit` once, with no secondary kick detector.
- Please visually review the final PNG set. Image viewing was prohibited during this finishing pass, so verification used the snapshot brightness maps, image statistics, renderer logs and geometry/material code only. Fine tooth-tip visibility, skin texture and the anatomical silhouette still need the manager's visual judgment.

# Resolved/shared observations

- Early runs recorded an unstable shared startup nod; the shared delta clamp now addresses its cause. No shared files were edited for this scene.
- The shared post shader emits X3577 (`isnan()` optimization) in the finishing renders. This is a warning, not a renderer exception or shader compile failure.

# Visual limitations

- Sonar water distortion is a geometric ripple in the ping rings, not full-screen refractive scene sampling.
