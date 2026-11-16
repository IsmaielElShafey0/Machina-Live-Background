# Requests to manager

None that block the scene. Two limits of the shared core were worked around locally:

- **Shadows from a scene light.** The Stage only gives shadows to its own key. The lantern is the key here, so `angler.js` owns a shadow-casting `SpotLight` on the bulb and the Stage's key has `castShadow: false`. The app's 30 Hz shadow refresh covers it. Coarse proxy meshes (colour and depth writes off) cast the shadows so the fine meshes are not drawn twice.
- **Depth of field and thin bright lines.** Whatever does not write depth takes the far field's blur; the halo's inner ring smeared into a band. `ocean.js` switches `depthWrite` on for that ring. A fresh shockwave's soft trail is still wide (it is transparent), so `waveSoft` is low.

# Known limits

- The first load meshes the fish, a few seconds on the high tier; later loads use the IndexedDB cache (one entry per quality tier).
- The lining's lantern light (core `mouthMaterial`, `lit`) ignores the upper lip's shadow, so the tongue does not receive shadows either: both are lit as if the lantern shone straight in.
- Viseme shaping is small by design (the jaw spreads 3.5% and narrows 5%): the mouth-corner webs and the lining's walls sit close together.
