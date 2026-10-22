import * as THREE from 'three';

// Shared beat-glow helpers. Every scene should make its light sources answer the music
// (see docs/SCENES.md, "Beat glow"):
//
//   const kick = new KickEnvelope();
//   kick.update(dt, t, audio, perf);          // once per frame
//   kick.flash                                // 0..1.5, jumps on each kick, decays in ~0.4 s
//   kick.at(t, delay)                         // the same flash, arriving `delay` s later (ripples)
//   kick.vox                                  // smoothed vocal level (mouth openness)
//   const halo = glowSprite(size, renderOrder) // additive soft light; tint material.color per frame

export class KickEnvelope {
  constructor(decay = 4) {
    this.decay = decay; this.flash = 0; this.vox = 0;
    this._count = -1; this._t = [-99, -99]; this._a = [0, 0];
  }
  update(dt, t, audio, perf) {
    const count = audio.beatCount || 0;
    const kicked = (perf.beatHit || count !== this._count) && this._count !== -1;
    this._count = count;
    if (kicked && perf.sleep < 0.5 && t - this._t[0] > 0.12) {
      const amp = Math.min(1.5, this.flash * 0.35 + 0.8 + (audio.bass || 0) * 0.5);
      this._t[1] = this._t[0]; this._a[1] = this._a[0];
      this._t[0] = t; this._a[0] = amp;
    }
    this.flash = this.at(t, 0);
    this.vox += ((perf.mouth?.open ?? 0) * (perf.awake ?? 1) - this.vox) * (1 - Math.exp(-dt * 12));
    return this;
  }
  at(t, delay) {
    let v = 0;
    for (let i = 0; i < 2; i++) {
      const x = t - this._t[i] - delay;
      if (x >= 0) v = Math.max(v, this._a[i] * Math.exp(-x * this.decay));
    }
    return v;
  }
}

let texture = null;
export function glowTexture() {
  if (texture) return texture;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.18, 'rgba(255,255,255,.55)');
  r.addColorStop(0.5, 'rgba(255,255,255,.12)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  texture = new THREE.CanvasTexture(c); texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function glowSprite(size, renderOrder = 0) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({
    map: glowTexture(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false,
  }));
  m.renderOrder = renderOrder;
  return m;
}
