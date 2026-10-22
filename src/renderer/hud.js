// Small terminal-style readout in the lower-right corner, above the taskbar.
// Labels come from the active scene's scene.json ("hud": { title, tag, vocal }).

const BAR = '▮';
const GAP = '▯';
const meter = (v, n = 10) => {
  const k = Math.round(Math.max(0, Math.min(1, v)) * n);
  return BAR.repeat(k) + GAP.repeat(n - k);
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export class Hud {
  constructor(el) {
    this.el = el;
    this.acc = 0;
    this.boot = performance.now();
    this.labels = { title: 'MACHINA', tag: '// MX-07', vocal: 'VOCALIZING' };
  }

  setLabels(labels) { this.labels = { ...this.labels, ...labels }; }

  setVisible(v) { this.el.style.display = v ? 'block' : 'none'; }

  setColor(primary, secondary) {
    this.el.style.setProperty('--hud-a', primary);
    this.el.style.setProperty('--hud-b', secondary);
  }

  update(dt, audio, perf) {
    this.acc += dt;
    if (this.acc < 0.12) return;
    this.acc = 0;
    const link = audio.status === 'live' || audio.status === 'listening' ? (audio.active ? 'RECEIVING' : 'LISTENING')
      : audio.status === 'demo' ? 'DEMO SIGNAL' : audio.status === 'error' ? 'NO SIGNAL — RETRYING' : 'CONNECTING';
    const mode = perf.sleep > 0.5 ? 'STANDBY' : audio.jaw > 0.25 ? this.labels.vocal : audio.active ? 'SYNCED' : 'IDLE';
    const up = Math.floor((performance.now() - this.boot) / 1000);
    const hh = String(Math.floor(up / 3600)).padStart(2, '0');
    const mm = String(Math.floor((up % 3600) / 60)).padStart(2, '0');
    const ss = String(up % 60).padStart(2, '0');
    this.el.innerHTML =
      `<div class="t">${esc(this.labels.title)} <span>${esc(this.labels.tag)}</span></div>` +
      `<div>AUDIO LINK <b>${link}</b></div>` +
      `<div>STATE&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; <b>${esc(mode)}</b></div>` +
      `<div>VOX&nbsp;&nbsp;${meter(audio.jaw)}</div>` +
      `<div>BASS&nbsp;${meter(audio.bass)}</div>` +
      `<div>HIGH&nbsp;${meter(audio.high)}</div>` +
      `<div class="dim">UPTIME ${hh}:${mm}:${ss} · KICKS ${String(audio.beatCount).padStart(5, '0')}</div>`;
  }
}
