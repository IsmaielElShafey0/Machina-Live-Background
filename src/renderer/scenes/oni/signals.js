// A local boundary around the shared performer. Valid shared values pass through
// unchanged; a broken startup sample cannot turn the mask inside out or overdrive
// its glow. Construction allocates once, and update reuses every nested object.
const valid = (value, min, max, fallback) =>
  Number.isFinite(value) && value >= min && value <= max ? value : fallback;
const level = value => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;

export function createSafeSignals() {
  return {
    t: 0,
    sleep: 0, awake: 1, wake: 0, dim: 1,
    groove: 0, happy: 0, breathe: 0, breath: 0.5, beatHit: false, barHit: false, phrase: false, bar: 0,
    nod: 0, look: { x: 0, y: 0 }, eye: { x: 0, y: 0 }, lookActive: false,
    yaw: 0, pitch: 0, roll: 0,
    jaw: 0, mouth: { open: 0, wide: 0, round: 0 },
    blink: 1, eyeOpen: 1,
    sing: 0, effort: 0, brow: 0, smile: 0, intensity: 1,
    kick: null,
    glow: { trim: 1, core: 1, mouth: 0.25, mid: 1, high: 1, blink: 0.35 },
  };
}

export function updateSafeSignals(out, perf, audio, t) {
  const time = Number.isFinite(t) ? t : 0;
  const beat = level(audio.beat), bass = level(audio.bass);
  const mid = level(audio.mid), high = level(audio.high);

  out.t = Number.isFinite(perf.t) ? perf.t : time;
  out.sleep = valid(perf.sleep, 0, 1, audio.silentFor > 20 ? 1 : 0);
  out.awake = valid(perf.awake, 0, 1, 1 - out.sleep);
  out.wake = valid(perf.wake, 0, 1, 0);
  out.dim = valid(perf.dim, 0.4, 1, 1 - out.sleep * 0.6);
  out.groove = valid(perf.groove, 0, 1, 0);
  out.happy = valid(perf.happy, 0, 1, 0);
  out.breathe = valid(perf.breathe, -1, 1, Math.sin(time * 1.15));
  out.breath = valid(perf.breath, 0, 1, 0.5 + 0.5 * out.breathe);
  out.beatHit = perf.beatHit === true;
  out.barHit = perf.barHit === true;
  out.phrase = perf.phrase === true;
  out.bar = valid(perf.bar, 0, 3, 0);
  out.lookActive = perf.lookActive === true;

  // The app allows a cursor X of 1.2; retaining it preserves ordinary edge gaze.
  out.look.x = valid(perf.look?.x, -1.2, 1.2, 0);
  out.look.y = valid(perf.look?.y, -1, 1, 0);
  // Pupils follow the saccadic gaze; without one they follow the head's target.
  out.eye.x = valid(perf.eye?.x, -1.3, 1.3, out.look.x);
  out.eye.y = valid(perf.eye?.y, -1.2, 1.2, out.look.y);
  const idleYaw = Math.sin(time * 0.37) * 0.05 + Math.sin(time * 0.13) * 0.04;
  out.yaw = valid(perf.yaw, -0.6, 0.6, (out.look.x * 0.38 + idleYaw) * out.awake);
  out.pitch = valid(perf.pitch, -0.4, 0.5, out.look.y * 0.16 + out.sleep * 0.2);
  out.roll = valid(perf.roll, -0.3, 0.3, Math.sin(time * 0.21) * 0.02);
  out.nod = Number.isFinite(perf.nod) && Math.abs(perf.nod) < 2 ? perf.nod : beat * 0.3;

  const opening = level(audio.jaw) * out.awake;
  out.mouth.open = valid(perf.mouth?.open, 0, 1, opening);
  out.mouth.wide = valid(perf.mouth?.wide, 0, 1, 0);
  out.mouth.round = valid(perf.mouth?.round, 0, 1, 0);
  out.jaw = valid(perf.jaw, 0, 1, out.mouth.open);
  out.blink = valid(perf.blink, 0, 1, 1);
  out.eyeOpen = valid(perf.eyeOpen, 0, 1.3,
    out.blink * (1 - out.sleep * 0.88) * (1 - opening * 0.12) + out.wake * 0.3);
  out.sing = valid(perf.sing, 0, 1, out.mouth.open > 0.1 ? 1 : 0);
  out.effort = valid(perf.effort, 0, 1, 0);
  out.brow = valid(perf.brow, -1, 1, 0);
  out.smile = valid(perf.smile, 0, 1, out.happy);
  out.intensity = valid(perf.intensity, 0, 2, 1);
  // The shared kick envelope (already updated this frame) drives every flash in the scene.
  out.kick = perf.kick && Number.isFinite(perf.kick.flash) ? perf.kick : null;

  const dim = out.dim, glow = out.glow, source = perf.glow;
  glow.trim = valid(source?.trim, 0, 8, (0.85 + high * 0.5 + beat * 0.6 + out.wake) * dim);
  glow.core = valid(source?.core, 0, 8,
    (0.7 + bass * 1.4 + beat * 1.2 + Math.sin(time * 2.2) * 0.12 + out.wake * 2) * dim);
  glow.mouth = valid(source?.mouth, 0, 8, (0.25 + out.mouth.open * 3.2) * dim);
  glow.mid = valid(source?.mid, 0, 8, (0.8 + mid * 1.2 + beat * 0.4) * dim);
  glow.high = valid(source?.high, 0, 8, (0.8 + high * 1.5) * dim);
  glow.blink = valid(source?.blink, 0, 8,
    Math.max(time % 1.6 < 0.12 ? 1.6 : 0.35, beat * 2) * (1 - out.sleep * 0.3));
  return out;
}
