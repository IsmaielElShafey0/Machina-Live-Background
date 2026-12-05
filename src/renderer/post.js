import * as THREE from 'three';
import * as GLSL from './post/shaders.js';

// The picture pipeline between a scene and the screen:
//
//   scene -> linear HDR target (half float, MSAA by tier, a depth texture only when a look needs it)
//   bloom    quarter-resolution prefilter (soft knee on the brightest channel) and a dual-filter
//            pyramid; light rays and anamorphic streaks ride on it
//   depth of field (far field only, opt-in)
//   composite: bloom, vignette, exposure, tone map, grade, sRGB, dither -> 8-bit
//   display:   FXAA + sharpening, lens fringe, scanlines, grain -> the canvas
//
// The scene, the bloom and the anti-aliasing render at an internal scale; the last pass always
// presents at the canvas's own pixels. A scene tunes the picture through its `post` object
// (docs/SCENES.md); every key is optional and the defaults are the classic Machina look.
// Every pass after the scene is one full-screen triangle, and they all draw inside a single
// renderer.render() (see draw()): on a phone the CPU, not the GPU, sets the frame rate.

const HALF = THREE.HalfFloatType;
const NONE = THREE.NoToneMapping;
const TONEMAPS = {
  none: NONE, aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, neutral: THREE.NeutralToneMapping,
  linear: THREE.LinearToneMapping, reinhard: THREE.ReinhardToneMapping, cineon: THREE.CineonToneMapping,
};

// The glow Machina has always had (three's UnrealBloomPass at radius 0.12), written as five
// gaussians: [sigma in pixels on a 1080-line frame, share]. The pyramid rebuilds this mix on
// whatever levels the resolution gives it, so the glow is as wide on a 4K panel as on a laptop.
const GLOW = [[4, 0.904], [13.9, 0.752], [39.8, 0.6], [104, 0.448], [257, 0.296]];
const GLOW_GAIN = 9;                      // UnrealBloom's own 3.0 times the sum of its shares
const HALATION = [0, 0.25, 0.6, 1, 1];    // how far each gaussian turns warm at halation 1
const WARM = [1.6, 0.56, 0.24];
const MAX_LEVELS = 9;

// Review looks: `--view=lookdof` and friends lay a representative look over the scene's own, to
// try a key without editing a scene.
const TEST_LOOKS = {
  lookdof: { dof: { range: 10, maxBlur: 12 } },
  lookrays: { rays: { source: [0, 2.3, -2.2], strength: 1 } },
  lookgrade: { grade: { contrast: 1.12, saturation: 1.08, vibrance: 0.3, shadowsTint: '#2a6f9c', highlightsTint: '#ffb27a', tintAmount: 0.5 } },
  lookstreak: { streak: 0.6 },
  lookhalation: { halation: 0.8 },
  lookagx: { tonemap: 'agx' },
  lookneutral: { tonemap: 'neutral' },
  looknone: { tonemap: 'none' },
  lookheat: { heat: { amount: 6, y0: 0, y1: 0.7, behind: true } },
  looktight: { bloomRadius: 0.15 },
  lookwide: { bloomRadius: 0.9 },
};

// ...and review tiers: the snapshot tool always runs the saved quality, so these stand in for
// the other tiers' post settings (and their render scale).
const TEST_TIERS = {
  tierultra: { msaa: 4, fx: 3, dof: true, rays: true, bloomLevels: 7 },
  tierbalanced: { msaa: 2, fx: 1, dof: false, rays: false, bloomLevels: 4, scale: 0.8 },
  tierbattery: { msaa: 0, fx: 0, dof: false, rays: false, bloomLevels: 4, scale: 0.6 },
};

// The post settings of a quality tier (main.js QUALITY); anything missing reads as the 'high' tier.
function readTier(q, debug) {
  const tier = {
    msaa: q.msaa ?? 4, bloom: q.bloom !== false, fx: q.fx ?? 2, fxaa: q.fxaa !== false,
    dof: q.dof !== false, rays: q.rays !== false, bloomLevels: q.bloomLevels ?? 6, scale: null,
    // Phones (main.js tierOverrides): tell the GPU each pass overwrites its whole target, so a
    // tiled GPU skips loading the old pixels into tile memory first. Off unless asked for.
    invalidate: q.invalidate === true,
  };
  for (const flag in TEST_TIERS) if (debug.has(flag)) Object.assign(tier, TEST_TIERS[flag]);
  if (debug.has('nomsaa')) tier.msaa = 0;
  return tier;
}

const num = (v, fallback) => (Number.isFinite(v) ? v : fallback);
const triple = (v, fallback) => (Array.isArray(v) ? [num(v[0], fallback), num(v[1], fallback), num(v[2], fallback)] : [num(v, fallback), num(v, fallback), num(v, fallback)]);
const encode = (x) => (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);

// A colour as linear [r, g, b]: an array of floats, a hex number or '#rrggbb' string, a
// THREE.Color, or 'primary' | 'secondary' | 'accent' looked up in the user's palette.
const _color = new THREE.Color();
function colour(v, palette, fallback) {
  if (v == null) return fallback;
  if (Array.isArray(v)) return triple(v, 1);
  if (v === 'primary' || v === 'secondary' || v === 'accent') {
    if (!palette || palette[v] == null) return fallback;
    v = palette[v];
  }
  if (!v.isColor) v = _color.set(v);
  return [v.r, v.g, v.b];
}

// A split-tone colour as the soft-light layer the composite blends with: 0.5 leaves a channel alone.
function softTone(rgb, amount) {
  if (!rgb) return [0.5, 0.5, 0.5];
  const d = rgb.map(encode);
  const l = Math.max(1e-3, 0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2]);
  return d.map((x) => Math.min(1, Math.max(0, 0.5 + (x / l * 0.5 - 0.5) * amount)));
}

// --view=postlog: what the chain is made of and what it costs (CPU, and GPU where the driver
// exposes timer queries; scene and post are timed on alternate frames).
function profiler(renderer, debug) {
  const gl = renderer.getContext();
  // (--view=drawlog times each draw with a query of its own, and queries don't nest.)
  const ext = debug.has('drawlog') ? null : gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const cpu = { scene: 0, post: 0 }, gpu = { scene: 0, post: 0 }, gpuN = { scene: 0, post: 0 };
  const pending = [];
  let frames = 0, mark = 0, open = null, next = 2.9;
  return {
    passes: 0,
    begin(part) {
      mark = performance.now();
      if (ext && !open && (frames & 1) === (part === 'post' ? 1 : 0)) {
        open = { query: gl.createQuery(), part };
        gl.beginQuery(ext.TIME_ELAPSED_EXT, open.query);
      }
    },
    end(part) {
      cpu[part] += performance.now() - mark;
      if (open && open.part === part) {
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        pending.push(open);
        open = null;
      }
    },
    frame(t, describe) {
      frames++;
      while (pending.length && gl.getQueryParameter(pending[0].query, gl.QUERY_RESULT_AVAILABLE)) {
        const { query, part } = pending.shift();
        if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) { gpu[part] += gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6; gpuN[part]++; }
        gl.deleteQuery(query);
      }
      if (t < 1) { frames = 0; this.passes = 0; cpu.scene = cpu.post = gpu.scene = gpu.post = gpuN.scene = gpuN.post = 0; }
      if (t < next || !frames) return;
      next = t + 5;
      const ms = (sum, n) => (n ? (sum / n).toFixed(2) : 'n/a');
      console.log(`postlog ${describe()} passes=${(this.passes / frames).toFixed(1)} cpuSceneMs=${ms(cpu.scene, frames)} cpuPostMs=${ms(cpu.post, frames)} gpuSceneMs=${ms(gpu.scene, gpuN.scene)} gpuPostMs=${ms(gpu.post, gpuN.post)}`);
    },
  };
}

export function createPost(renderer, scene, camera, quality = {}, debug = new Set()) {
  const tier = readTier(quality || {}, debug);
  const fine = tier.bloomLevels >= 6;   // the full-quality glow filters
  const lite = tier.fx < 1;             // the battery tier: every pass at its cheapest
  const prof = debug.has('postlog') ? profiler(renderer, debug) : null;

  // ---------------------------------------------------------------- passes

  const pass = (fragmentShader, uniforms, defines = {}) => new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: GLSL.VERT, fragmentShader, uniforms, defines,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending,
  });
  const tx = () => ({ value: null });
  const f1 = (v = 0) => ({ value: v });
  const v2 = () => ({ value: new THREE.Vector2() });
  const v3 = () => ({ value: new THREE.Vector3() });
  const v4 = () => ({ value: new THREE.Vector4() });
  const displayUniforms = () => ({ tMap: tx(), uTexel: v2(), uSharp: f1(), uLens: v4(), uPixel: v2(), uFilm: v4(), uSeed: f1() });
  const m = {
    prefilter: pass(GLSL.PREFILTER, { tScene: tx(), uTexel: v2(), uCurve: v4() }, { PREFILTER_TAPS: fine ? 16 : 4 }),
    down: pass(GLSL.DOWN, { tMap: tx(), uTexel: v2() }),
    up: pass(GLSL.UP, { tLow: tx(), tHigh: tx(), uTexel: v2(), uLow: v3(), uHigh: v3() }),
    top: pass(GLSL.UP, { tLow: tx(), tHigh: tx(), uTexel: v2(), uLow: v3(), uHigh: v3(), tRays: tx(), uRays: v3(), tStreak: tx(), uStreak: v3() }),
    soft: pass(GLSL.SOFT, { tMap: tx(), uTexel: v2() }),
    rays: pass(GLSL.RAYS, { tMap: tx(), uSource: v2(), uRays: v4() }, { RAY_TAPS: tier.fx >= 3 ? 32 : 24 }),
    streakCut: pass(GLSL.STREAK_CUT, { tMap: tx(), uTexel: v2(), uCut: { value: new THREE.Vector2(1, 4) } }),
    streakBlur: pass(GLSL.STREAK_BLUR, { tMap: tx(), uTexel: v2(), uStep: f1(1) }),
    dofPre: pass(GLSL.DOF_PRE, { tScene: tx(), tDepth: tx(), uClip: v2(), uDof: v3(), uTexel: v2() }),
    dofBlur: pass(GLSL.DOF_BLUR, { tMap: tx(), uTexel: v2(), uBlur: v2() }, { DOF_TAPS: tier.fx >= 3 ? 24 : 16 }),
    composite: pass(GLSL.COMPOSITE, {
      tScene: tx(), tBloom: tx(), tDepth: tx(), tDof: tx(), uToneMap: f1(THREE.ACESFilmicToneMapping), toneMappingExposure: f1(1),
      uVig: v3(), uJitter: f1(), uBloom: f1(), uClip: v2(), uDof: v3(), uHeat: v4(), uHeatWave: v4(),
      uLift: v3(), uGain: v3(), uInvGamma: v3(), uGrade: v4(), uShadows: v3(), uHighlights: v3(),
    }),
    display: pass(GLSL.DISPLAY, displayUniforms(), { UPSCALE: 0 }),   // anti-aliasing (and the finish when nothing is upscaled)
    present: pass(GLSL.DISPLAY, displayUniforms(), { UPSCALE: 1 }),   // upscale to the canvas, then the finish
  };
  if (debug.has('drawlog')) for (const key in m) m[key].name = key; // what that review calls each pass
  // Swap a material's defines; the shader is only rebuilt when they really changed.
  function define(material, defines) {
    const key = JSON.stringify(defines);
    if (material.userData.key === key) return;
    material.userData.key = key;
    material.defines = defines;
    material.needsUpdate = true;
  }

  const triangle = new THREE.BufferGeometry();
  triangle.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const tri = new THREE.Mesh(triangle, m.composite);
  const gl = renderer.getContext();
  const COLOR0 = [gl.COLOR_ATTACHMENT0];
  const DEPTH = [gl.DEPTH_ATTACHMENT];
  tri.frustumCulled = false;
  const eye = new THREE.Camera();

  // A renderer.render() per pass repeats all of three.js's setup and teardown each time (matrices,
  // render state, lights, render list, and a forgotten material and camera, so every pass uploads
  // them afresh): about a third of the chain's CPU time on a phone. So the passes run once inside
  // the render() of an empty scene, from its onAfterRender, each drawn with renderBufferDirect():
  // the same draws into the same targets with the same uniforms, without the setup in between.
  const runner = new THREE.Scene();
  const batch = { ready: false, on: false, last: null, error: null };
  runner.onAfterRender = () => {
    try { passes(); } catch (err) { batch.error = err; }
  };
  // renderBufferDirect() uploads no geometry (render() does): until a frame has gone the full way
  // the triangle is not on the GPU and would draw black. A restored context has lost it again.
  renderer.domElement.addEventListener('webglcontextrestored', () => { batch.ready = false; });

  // draw() only draws the full-screen triangle. A pass that renders anything else (a scene, a mesh
  // of its own) needs render() and cannot run inside the batch: give its frames the full way
  // (the `full` test in render()).
  function draw(material, target) {
    tri.material = material;
    renderer.setRenderTarget(target);
    // Every pass is an opaque full-screen triangle: nothing of the target's old content survives.
    if (tier.invalidate && target) gl.invalidateFramebuffer(gl.FRAMEBUFFER, COLOR0);
    if (batch.on) {
      // three.js uploads a material's uniforms only when the material changes: a pass with the same
      // material as the pass before must ask, or it draws with that pass's inputs.
      if (material === batch.last) material.uniformsNeedUpdate = true;
      batch.last = material;
      renderer.renderBufferDirect(eye, runner, triangle, material, tri, null);
    } else renderer.render(tri, eye);
    if (prof) prof.passes++;
  }
  function batched() {
    // The scene target unbound first, or render() resolves its multisampling a second time.
    renderer.setRenderTarget(null);
    batch.on = true;
    batch.last = null;
    try { renderer.render(runner, eye); } finally { batch.on = false; }
    // A pass that threw is thrown again here, once render() has put three.js's own state back.
    if (batch.error) { const err = batch.error; batch.error = null; throw err; }
  }

  // ---------------------------------------------------------------- targets

  const targets = new Map();
  let keep = new Set();
  // Colour-only targets (no depth buffer nobody reads), made or resized on demand.
  function target(key, w, h, type = HALF) {
    let t = targets.get(key);
    if (!t) targets.set(key, t = new THREE.WebGLRenderTarget(w, h, { type, depthBuffer: false }));
    else if (t.width !== w || t.height !== h) t.setSize(w, h);
    keep.add(key);
    return t;
  }
  let sceneRT = null, sceneKey = '';

  // ---------------------------------------------------------------- state

  const look = {};                        // the scene's look, resolved (configure)
  const user = {};                        // the user's multipliers
  const size = { w: 0, h: 0, iw: 0, ih: 0, scale: 1, unit: 1 };
  const plan = {};                        // what the chain consists of right now (rebuild)
  const live = { bloom: 0.36, fringe: 1, t: 0, fade: 1, focus: null, frame: 0 };
  const glow = { n: 0, down: [], up: [], out: null, share: Array.from({ length: MAX_LEVELS }, () => new THREE.Vector3()) };
  const _px = new THREE.Vector2();
  const _v = new THREE.Vector3();
  const _one = new THREE.Vector3(1, 1, 1);
  let dirty = true;

  // Blur each pyramid level adds, as the sigma (in internal pixels) of what reaches the screen.
  function glowSigmas(reach) {
    let down = fine ? 3.33 : 1.33, up = 0;
    const tail = fine ? 7.33 : 2.67;
    const sigma = [];
    for (let k = 0; k < MAX_LEVELS; k++) {
      const s = 4 * 2 ** k;
      if (k > 0) { down += 1.833 * (s / 2) ** 2; up += 0.667 * s * s; }
      sigma.push(Math.sqrt(down + up + tail));
      if (k > 0 && (sigma[k] >= reach || Math.min(size.iw, size.ih) / (s * 2) < 2)) break;
    }
    return sigma;
  }

  // Lays the chain out for the current look, tier, tone mapping and canvas: which passes run,
  // their targets and every uniform that does not change from frame to frame.
  function rebuild() {
    dirty = false;
    keep = new Set();
    plan.seen = renderer.toneMapping;
    const graded = (look.tonemap ?? renderer.toneMapping) !== NONE;
    const finish = !debug.has('nofinish');

    const scale = Math.min(1, Math.max(0.25, tier.scale ?? size.scale));
    const iw = size.iw = Math.max(1, Math.round(size.w * scale));
    const ih = size.ih = Math.max(1, Math.round(size.h * scale));
    const scaled = iw !== size.w || ih !== size.h;
    const unit = size.unit = Math.min(iw, ih) / 1080;   // internal pixels per pixel of a 1080-line frame
    const short = Math.min(size.w, size.h);

    plan.bloom = tier.bloom && !debug.has('nobloom') && look.bloom * user.bloom > 0;
    plan.dof = tier.dof && !debug.has('nodof') && !!look.dof && look.dof.maxBlur > 0;
    plan.rays = plan.bloom && tier.rays && !debug.has('norays') && !!look.rays && look.rays.strength > 0;
    plan.streak = plan.bloom && look.streak > 0;
    // Haze that must stay behind the hero needs depth; on tiers without it the haze is left out.
    const heatDepth = !!look.heat && look.heat.behind != null;
    plan.heat = !!look.heat && look.heat.amount > 0 && (!heatDepth || tier.dof);
    plan.depth = plan.dof || (plan.heat && heatDepth);

    // The scene target. Its depth is only resolved into a texture when a look reads it.
    const key = `${iw}x${ih}/${tier.msaa}/${plan.depth}`;
    if (key !== sceneKey) {
      sceneKey = key;
      if (sceneRT) sceneRT.dispose();
      sceneRT = new THREE.WebGLRenderTarget(iw, ih, {
        type: HALF, samples: tier.msaa, resolveDepthBuffer: plan.depth, depthTexture: plan.depth ? new THREE.DepthTexture(iw, ih) : null,
      });
    }

    // Bloom pyramid, from a quarter of the internal resolution down.
    if (plan.bloom) {
      const spread = 4 ** (look.bloomRadius - 0.5);
      const sigma = glowSigmas(GLOW[GLOW.length - 1][0] * unit * spread);
      const n = glow.n = sigma.length;
      for (let k = 0; k < n; k++) {
        const w = Math.max(1, Math.round(iw / (4 * 2 ** k))), h = Math.max(1, Math.round(ih / (4 * 2 ** k)));
        glow.down[k] = target(`down${k}`, w, h);
        if (k < n - 1) glow.up[k] = target(`up${k}`, w, h);
      }
      // The top level goes through one more soft doubling on the fine tiers, so tight glows stay round.
      glow.out = fine ? target('glow', Math.max(1, Math.round(iw / 2)), Math.max(1, Math.round(ih / 2))) : glow.up[0];
      // Each reference gaussian is split between the two levels around its width, keeping its variance.
      for (const s of glow.share) s.set(0, 0, 0);
      GLOW.forEach(([px, part], j) => {
        const want = px * unit * spread;
        let k = 0;
        while (k < n - 2 && sigma[k + 1] < want) k++;
        const f = Math.min(1, Math.max(0, (want * want - sigma[k] ** 2) / (sigma[k + 1] ** 2 - sigma[k] ** 2)));
        const warm = look.halation * HALATION[j];
        _v.fromArray(look.bloomTint).multiplyScalar(part / 3);
        _v.set(_v.x * (1 + (WARM[0] - 1) * warm), _v.y * (1 + (WARM[1] - 1) * warm), _v.z * (1 + (WARM[2] - 1) * warm));
        glow.share[k].addScaledVector(_v, 1 - f);
        glow.share[k + 1].addScaledVector(_v, f);
      });
      m.prefilter.uniforms.uTexel.value.set(1 / iw, 1 / ih);
      m.prefilter.uniforms.uCurve.value.set(look.bloomThreshold, look.bloomThreshold + Math.max(1e-3, look.bloomKnee * 0.4), look.bloomSaturated, look.bloomFireflies * 0.25);
      define(m.top, { RAYS: plan.rays, STREAK: plan.streak });
      if (plan.rays) {
        plan.raysA = target('raysA', glow.down[0].width, glow.down[0].height);
        plan.raysB = target('raysB', glow.down[0].width, glow.down[0].height);
        m.rays.uniforms.tMap.value = glow.down[0].texture;
        m.top.uniforms.tRays.value = plan.raysB.texture;
      }
      if (plan.streak) {
        const a = target('streakA', Math.max(1, Math.round(glow.down[0].width / 4)), glow.down[0].height);
        const b = target('streakB', a.width, a.height);
        m.streakCut.uniforms.tMap.value = glow.down[0].texture;
        m.streakCut.uniforms.uTexel.value.set(1 / glow.down[0].width, 1 / glow.down[0].height);
        m.streakBlur.uniforms.uTexel.value.set(1 / a.width, 1 / a.height);
        m.streakBlur.uniforms.uStep.value = Math.min(2.5, Math.max(0.5, unit));
        m.top.uniforms.tStreak.value = a.texture;
        m.top.uniforms.uStreak.value.fromArray(look.streakTint).multiplyScalar(look.streak * 3);
        plan.streakA = a;
        plan.streakB = b;
      }
    }

    // Depth of field: two half-resolution targets.
    if (plan.dof) {
      const w = Math.max(1, Math.round(iw / 2)), h = Math.max(1, Math.round(ih / 2));
      plan.dofA = target('dofA', w, h);
      plan.dofB = target('dofB', w, h);
      m.dofPre.uniforms.tScene.value = sceneRT.texture;
      m.dofPre.uniforms.tDepth.value = sceneRT.depthTexture;
      m.dofPre.uniforms.uTexel.value.set(1 / iw, 1 / ih);
      m.dofBlur.uniforms.uTexel.value.set(1 / w, 1 / h);
      m.dofBlur.uniforms.uBlur.value.set(look.dof.maxBlur * unit / 2, look.dof.bokeh);
      m.soft.uniforms.uTexel.value.set(1 / w, 1 / h);
    }

    // Display passes. Anti-aliasing and sharpening share one pass at the internal resolution; when
    // nothing is upscaled the finish joins it and the composite is the only other full-screen pass.
    // A picture shown as it is (NoToneMapping: videos and photos) is neither filtered nor sharpened
    // unless its look asks.
    const sharp = Math.min(1, Math.max(0, look.sharpen ?? (graded ? 0.25 : 0)));
    const aa = tier.fxaa && !debug.has('nofxaa') && (look.fxaa ?? graded);
    const lens = finish && (look.aberration * user.fringe > 0 || look.scan * user.scanlines > 0 || look.grain * user.grain > 0);
    const cubic = scaled && !lite;
    plan.first = aa || (sharp > 0 && !cubic) || (!scaled && lens);
    plan.second = scaled;
    define(m.display, { UPSCALE: 0, AA: aa, SUBPIXEL: '0.5', SHARP: sharp > 0 && !cubic, FINISH: !scaled && lens });
    define(m.present, { UPSCALE: cubic ? 2 : 1, FINISH: lens });
    m.display.uniforms.uSharp.value = -0.2 * sharp;
    m.present.uniforms.uSharp.value = 0.5 + 0.3 * Math.min(1, sharp * 2);
    const ldr = plan.first || plan.second ? target('ldr', iw, ih, THREE.UnsignedByteType) : null;
    plan.ldr = ldr;
    plan.aaOut = plan.first && plan.second ? target('ldr2', iw, ih, THREE.UnsignedByteType) : null;
    for (const d of [m.display, m.present]) {
      const u = d.uniforms;
      u.uTexel.value.set(1 / iw, 1 / ih);
      u.uPixel.value.set(1 / size.w, 1 / size.h);
      u.uLens.value.y = size.w * 2 / Math.hypot(size.w, size.h);
      u.uLens.value.z = size.h * 2 / Math.hypot(size.w, size.h);
      // Scanline period and grain size in whole device pixels, scaled with the panel.
      u.uFilm.value.set(look.scan * user.scanlines, Math.PI * 2 / Math.max(2, Math.round(short / 270)), look.grain * user.grain, Math.max(1, Math.round(short / 1080)));
    }
    if (ldr) m.display.uniforms.tMap.value = ldr.texture;
    if (scaled) m.present.uniforms.tMap.value = (plan.aaOut || ldr).texture;

    // Composite.
    const c = m.composite.uniforms;
    define(m.composite, {
      BLOOM: plan.bloom, DOF: plan.dof, HEAT: plan.heat, HEAT_DEPTH: plan.heat && heatDepth,
      GRADE: !!look.grade, OPAQUE: !ldr,
    });
    c.tScene.value = sceneRT.texture;
    c.tDepth.value = sceneRT.depthTexture;
    c.tBloom.value = plan.bloom ? glow.out.texture : null;
    c.tDof.value = plan.dof ? plan.dofA.texture : null;
    const aspect = size.w / size.h;
    c.uVig.value.set(finish ? look.vignette * user.vignette : 0, Math.max(aspect / (16 / 9), 1), Math.max(16 / 9 / aspect, 1));
    if (plan.heat) {
      const wave = Math.PI * 2 / (60 * unit * look.heat.scale);
      c.uHeatWave.value.set(wave * iw, wave * ih, look.heat.amount * unit / iw, look.heat.amount * unit / ih);
    }
    if (look.grade) {
      const g = look.grade;
      c.uLift.value.fromArray(g.lift);
      c.uGain.value.fromArray(g.gain);
      c.uInvGamma.value.set(1 / Math.max(0.05, g.gamma[0]), 1 / Math.max(0.05, g.gamma[1]), 1 / Math.max(0.05, g.gamma[2]));
      c.uGrade.value.set(g.saturation, g.vibrance, Math.min(1, Math.max(-1, 2 * (g.contrast - 1))), g.balance * 0.5);
      c.uShadows.value.fromArray(softTone(g.shadows, g.amount));
      c.uHighlights.value.fromArray(softTone(g.highlights, g.amount));
    }

    for (const [k, t] of targets) if (!keep.has(k)) { t.dispose(); targets.delete(k); }
  }

  function describe() {
    const on = ['bloom', 'rays', 'streak', 'dof', 'heat'].filter((k) => plan[k]).join('+') || 'none';
    return `canvas=${size.w}x${size.h} internal=${size.iw}x${size.ih} msaa=${tier.msaa} fx=${tier.fx} glowLevels=${plan.bloom ? glow.n : 0} on=${on}`;
  }

  // Every pass after the scene, from the scene target to the canvas.
  function passes() {
    const unit = size.unit;
    const jitter = live.frame * 5.588238;

    if (plan.bloom) {
      const { n, down, up, share } = glow;
      m.prefilter.uniforms.tScene.value = sceneRT.texture;
      draw(m.prefilter, down[0]);
      for (let k = 1; k < n; k++) {
        m.down.uniforms.tMap.value = down[k - 1].texture;
        m.down.uniforms.uTexel.value.set(1 / down[k - 1].width, 1 / down[k - 1].height);
        draw(m.down, down[k]);
      }
      if (plan.rays) {
        // The light's place on screen; behind the camera it throws nothing.
        const r = look.rays;
        _v.fromArray(r.source).applyMatrix4(camera.matrixWorldInverse);
        const ahead = _v.z < -camera.near;
        _v.applyMatrix4(camera.projectionMatrix);
        m.top.uniforms.uRays.value.fromArray(r.tint).multiplyScalar(ahead ? r.strength * 0.3 : 0);
        if (ahead) {
          m.rays.uniforms.uSource.value.set(_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5);
          m.rays.uniforms.uRays.value.set(0.9, r.decay, r.radius, size.iw / size.ih);
          draw(m.rays, plan.raysA);
          // The march is jittered against banding; a soft pass takes the jitter's grain back out.
          m.soft.uniforms.tMap.value = plan.raysA.texture;
          m.soft.uniforms.uTexel.value.set(1 / plan.raysA.width, 1 / plan.raysA.height);
          draw(m.soft, plan.raysB);
        }
      }
      if (plan.streak) {
        draw(m.streakCut, plan.streakA);
        m.streakBlur.uniforms.tMap.value = plan.streakA.texture;
        draw(m.streakBlur, plan.streakB);
        m.streakBlur.uniforms.tMap.value = plan.streakB.texture;
        draw(m.streakBlur, plan.streakA);
      }
      for (let k = n - 2; k >= 0; k--) {
        const u = (k === 0 ? m.top : m.up).uniforms;
        const deepest = k === n - 2;
        u.tLow.value = (deepest ? down[k + 1] : up[k + 1]).texture;
        u.tHigh.value = down[k].texture;
        u.uTexel.value.set(1 / down[k + 1].width, 1 / down[k + 1].height);
        u.uLow.value.copy(deepest ? share[k + 1] : _one);
        u.uHigh.value.copy(share[k]);
        draw(k === 0 ? m.top : m.up, up[k]);
      }
      if (glow.out !== up[0]) {
        m.soft.uniforms.tMap.value = up[0].texture;
        m.soft.uniforms.uTexel.value.set(1 / up[0].width, 1 / up[0].height);
        draw(m.soft, glow.out);
      }
    }

    const c = m.composite.uniforms;
    const tone = look.tonemap ?? renderer.toneMapping;
    const focus = look.dof && look.dof.focus != null ? look.dof.focus : live.focus ?? Math.hypot(camera.position.x, camera.position.z);
    if (plan.depth) c.uClip.value.set(camera.near, camera.far);
    if (plan.dof) {
      const d = look.dof;
      m.dofPre.uniforms.uClip.value.set(camera.near, camera.far);
      m.dofPre.uniforms.uDof.value.set(focus, 1 / d.range, d.bokeh);
      draw(m.dofPre, plan.dofA);
      m.dofBlur.uniforms.tMap.value = plan.dofA.texture;
      draw(m.dofBlur, plan.dofB);
      // A soft pass hides the gather's sampling pattern.
      m.soft.uniforms.tMap.value = plan.dofB.texture;
      m.soft.uniforms.uTexel.value.set(1 / plan.dofB.width, 1 / plan.dofB.height);
      draw(m.soft, plan.dofA);
      c.uDof.value.set(focus, 1 / d.range, d.maxBlur * unit / 2);
    }
    if (plan.heat) {
      const h = look.heat;
      c.uHeat.value.set(h.y0, h.y1, live.t * h.speed * 2.2, h.behind === true ? focus + 1 : h.behind ?? 0);
    }
    c.uToneMap.value = tone;
    // Exposure belongs to the tone curve; a picture shown as it is only takes the user's
    // brightness and the fade.
    c.toneMappingExposure.value = (tone === NONE ? 1 : look.exposure ?? renderer.toneMappingExposure) * user.brightness * live.fade;
    c.uBloom.value = live.bloom * GLOW_GAIN;
    c.uJitter.value = jitter;
    draw(m.composite, plan.ldr);

    if (plan.ldr) {
      const last = (plan.second ? m.present : m.display).uniforms;
      last.uLens.value.x = live.fringe * Math.min(size.w, size.h) / 1080;
      last.uLens.value.w = jitter;
      last.uSeed.value = Math.floor(live.t * 24) % 4096;
      if (plan.first) draw(m.display, plan.aaOut);
      if (plan.second) draw(m.present, null);
    }
  }

  // ---------------------------------------------------------------- api

  const post = {
    // look: the scene's `post` object. user: the user's multipliers on top of it
    // { brightness, bloom, grain, scanlines, fringe, vignette, flash, palette }, all 1 by default.
    configure(o = {}, u = {}) {
      o = { ...(o || {}) };
      u = u || {};
      for (const flag in TEST_LOOKS) if (debug.has(flag)) Object.assign(o, TEST_LOOKS[flag]);
      const palette = u.palette || null;
      for (const k of ['brightness', 'bloom', 'grain', 'scanlines', 'fringe', 'vignette', 'flash']) user[k] = Math.max(0, num(u[k], 1));

      // The five classic keys keep their meaning: scales of 1 and absolute amounts, 0 is off.
      look.bloom = Math.max(0, num(o.bloom, 1));
      look.aberration = Math.max(0, num(o.aberration, 1));
      look.scan = Math.max(0, num(o.scan, 0.035));
      look.grain = Math.max(0, num(o.grain, 0.035));
      look.vignette = Math.max(0, num(o.vignette, 1));

      look.bloomThreshold = num(o.bloomThreshold, 1);
      look.bloomKnee = Math.max(0, num(o.bloomKnee, 0.5));
      look.bloomRadius = Math.min(1, Math.max(0, num(o.bloomRadius, 0.5)));
      look.bloomSaturated = Math.min(1, Math.max(0, num(o.bloomSaturated, 0.3)));
      look.bloomFireflies = Math.min(1, Math.max(0, num(o.bloomFireflies, 0)));
      look.bloomTint = colour(o.bloomTint, palette, [1, 1, 1]);
      look.beatBloom = num(o.beatBloom, 1);
      look.halation = Math.max(0, num(o.halation, 0));
      look.streak = Math.max(0, num(o.streak, 0));
      look.streakTint = colour(o.streakTint, palette, colour('primary', palette, [0.55, 0.75, 1]));
      look.aberrationMax = Math.max(0, num(o.aberrationMax, 3));
      look.beatAberration = num(o.beatAberration, 1);
      look.exposure = num(o.exposure, null);          // null: the renderer's own (1.05)
      look.tonemap = TONEMAPS[o.tonemap] ?? null;     // null: renderer.toneMapping, read every frame
      look.sharpen = num(o.sharpen, null);
      look.fxaa = typeof o.fxaa === 'boolean' ? o.fxaa : null;

      const g = !debug.has('nograde') && o.grade;
      look.grade = g ? {
        lift: triple(g.lift, 0), gamma: triple(g.gamma, 1), gain: triple(g.gain, 1),
        saturation: Math.max(0, num(g.saturation, 1)), vibrance: num(g.vibrance, 0), contrast: num(g.contrast, 1),
        shadows: colour(g.shadowsTint, palette, null), highlights: colour(g.highlightsTint, palette, null),
        amount: Math.max(0, num(g.tintAmount, 0.35)), balance: Math.min(1, Math.max(-1, num(g.balance, 0))),
      } : null;

      const d = o.dof === true ? {} : o.dof;
      look.dof = d ? { focus: num(d.focus, null), range: Math.max(0.01, num(d.range, 12)), maxBlur: Math.max(0, num(d.maxBlur, 10)), bokeh: Math.max(0, num(d.bokeh, 0.5)) } : null;

      const r = o.rays;
      const source = r && (r.source && r.source.isVector3 ? r.source.toArray() : r.source);
      look.rays = Array.isArray(source) && source.length === 3 ? {
        source, strength: Math.max(0, num(r.strength, 1)), decay: Math.min(1, Math.max(0.5, num(r.decay, 0.96))),
        radius: Math.max(0.01, num(r.radius, 0.5)), tint: colour(r.tint, palette, [1, 1, 1]),
      } : null;

      const h = o.heat;
      const y0 = h ? num(h.y0, 0) : 0, y1 = h ? num(h.y1, 0.5) : 0.5;
      look.heat = h && y0 !== y1 ? {
        amount: Math.max(0, num(h.amount, 4)), y0, y1, speed: num(h.speed, 1), scale: Math.max(0.1, num(h.scale, 1)),
        behind: h.behind === true ? true : num(h.behind, null),
      } : null;

      dirty = true;
    },

    // w, h: canvas size in CSS pixels; pixelRatio: its device-pixel ratio. scale (<= 1) is the
    // internal render scale: scene, bloom and anti-aliasing render at scale, the last pass
    // presents at the canvas's own resolution. (The canvas size itself is read from the renderer
    // every frame, so a resize allocates once, whichever of the two is told first.)
    setSize(w, h, pixelRatio, scale = 1) {
      size.scale = num(scale, 1);
      dirty = true;
    },

    // extra: { exposure: 0..1 fade for intros and transitions, punch: 0..1 an impact the lens
    // answers like a kick, focus: camera-to-subject distance for the depth of field }.
    update(t, audio, sleep = 0, extra = {}) {
      const hit = Math.max((audio.beat || 0) * user.flash, num(extra.punch, 0));
      live.t = t;
      live.fade = Math.min(1, Math.max(0, num(extra.exposure, 1)));
      live.focus = num(extra.focus, null);
      live.bloom = (0.36 + (audio.bass || 0) * 0.1 + hit * 0.14 * look.beatBloom) * (1 - sleep * 0.3) * look.bloom * user.bloom;
      // Lens fringe in pixels of a 1080-line frame: one at rest, up to three on a kick, never more
      // than the look's cap.
      live.fringe = Math.min(look.aberrationMax, (1 + 2 * hit * look.beatAberration * (1 - sleep)) * look.aberration * user.fringe);
    },

    render() {
      renderer.getDrawingBufferSize(_px);
      if (_px.x !== size.w || _px.y !== size.h) { size.w = _px.x; size.h = _px.y; dirty = true; }
      if (renderer.toneMapping !== plan.seen) dirty = true;
      // A frame that lays the chain out afresh (new targets, programs, defines) goes the full way.
      const fresh = dirty;
      if (dirty) rebuild();
      const autoClear = renderer.autoClear;
      live.frame = (live.frame + 1) % 64;

      if (prof) prof.begin('scene');
      renderer.setRenderTarget(sceneRT);
      if (!autoClear) renderer.clear();
      renderer.render(scene, camera);
      // Nobody reads this depth buffer after the scene (no depth of field or heat): drop it.
      if (tier.invalidate && !plan.depth && !tier.msaa) gl.invalidateFramebuffer(gl.FRAMEBUFFER, DEPTH);
      if (prof) { prof.end('scene'); prof.begin('post'); }
      renderer.autoClear = false;

      // The full way, a render() per pass: until it has put the triangle on the GPU, on a frame
      // that rebuilt the chain, and with --view=nobatch (to compare against the batch).
      const full = !batch.ready || fresh || debug.has('nobatch');
      if (full) {
        passes();
        batch.ready = true;
      } else batched();

      renderer.setRenderTarget(null);
      renderer.autoClear = autoClear;
      if (prof) { prof.end('post'); prof.frame(live.t, describe); }
    },
  };
  post.configure();
  return post;
}
