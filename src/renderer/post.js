import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { Pass, FullScreenQuad } from 'three/addons/postprocessing/Pass.js';

// Display-referred finishing pass: lens fringing, scanlines, vignette, grain.
const FinishShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uAberration: { value: 0.002 },
    uScan: { value: 0.035 },
    uVignette: { value: 1 },
    uGrain: { value: 0.035 },
    uRes: { value: new THREE.Vector2(1920, 1080) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uAberration;
    uniform float uScan;
    uniform float uVignette;
    uniform float uGrain;
    uniform vec2 uRes;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec2 c = vUv - 0.5;
      float r2 = dot(c, c);
      vec2 off = c * uAberration * (0.5 + r2 * 4.0);
      vec3 col;
      col.r = texture2D(tDiffuse, vUv + off).r;
      col.g = texture2D(tDiffuse, vUv).g;
      col.b = texture2D(tDiffuse, vUv - off).b;
      float line = 0.5 + 0.5 * sin(vUv.y * uRes.y * 1.5708);
      col *= 1.0 - uScan * line;
      float v = smoothstep(0.95, 0.25, length(c * vec2(1.0, 1.15)));
      col *= mix(1.0, v, uVignette);
      float n = hash(vUv * uRes + fract(uTime * 13.7) * 100.0) - 0.5;
      col += n * uGrain * (0.4 + 0.6 * (1.0 - dot(col, vec3(0.333))));
      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `,
};

// Renders the scene into its own multisampled target and copies the resolved image into the chain.
// (Bloom blends back into its input buffer; on an MSAA target that buffer has already been
// resolved and invalidated, which blacks out the frame.)
class MultisampleRenderPass extends Pass {
  constructor(scene, camera, samples) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples });
    this.copy = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { tDiffuse: { value: this.target.texture } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      // Clamp: a hot specular can overflow half-float to Inf/NaN, which bloom would smear over the frame.
      fragmentShader: `
        uniform sampler2D tDiffuse;
        varying vec2 vUv;
        void main() {
          vec3 c = texture2D(tDiffuse, vUv).rgb;
          if (any(isnan(c)) || any(isinf(c))) c = vec3(0.0);
          gl_FragColor = vec4(min(c, vec3(40.0)), 1.0);
        }`,
      depthTest: false,
      depthWrite: false,
    }));
    this.needsSwap = false;
  }

  setSize(w, h) { this.target.setSize(w, h); }

  render(renderer, writeBuffer, readBuffer) {
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
    this.copy.render(renderer);
  }
}

export function createPost(renderer, scene, camera, { msaa = 4, bloom = true }, debug = new Set()) {
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  const composer = new EffectComposer(renderer, target);
  const samples = debug.has('nomsaa') ? 0 : msaa;
  composer.addPass(new MultisampleRenderPass(scene, camera, samples));
  const bloomPass = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.45, 0.12, 1.1);
  bloomPass.enabled = bloom && !debug.has('nobloom');
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());
  const finish = new ShaderPass(FinishShader);
  finish.enabled = !debug.has('nofinish');
  composer.addPass(finish);

  // Scenes may tone the finish down (a video wallpaper wants its own picture, not scanlines over it):
  // active.post = { bloom: scale, aberration: scale, scan, grain, vignette }.
  const look = { bloom: 1, aberration: 1 };
  return {
    composer,
    bloom: bloomPass,
    finish,
    configure(o = {}) {
      look.bloom = o.bloom ?? 1;
      look.aberration = o.aberration ?? 1;
      finish.uniforms.uScan.value = o.scan ?? 0.035;
      finish.uniforms.uGrain.value = o.grain ?? 0.035;
      finish.uniforms.uVignette.value = o.vignette ?? 1;
      bloomPass.enabled = bloom && !debug.has('nobloom') && look.bloom > 0;
    },
    setSize(w, h, pixelRatio) {
      composer.setPixelRatio(pixelRatio);
      composer.setSize(w, h);
      finish.uniforms.uRes.value.set(w * pixelRatio, h * pixelRatio);
    },
    update(t, audio, sleep) {
      finish.uniforms.uTime.value = t;
      finish.uniforms.uAberration.value = (0.0007 + audio.beat * 0.0035 * (1 - sleep)) * look.aberration;
      bloomPass.strength = (0.36 + audio.bass * 0.1 + audio.beat * 0.14) * (1 - sleep * 0.3) * look.bloom;
    },
    render(dt) { composer.render(dt); },
  };
}
