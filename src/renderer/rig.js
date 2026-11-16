import * as THREE from 'three';
import { KickEnvelope } from './core/glow.js';

// Camera life. The wallpaper loop (main.js) frames the scene's shot once per resize; this rig then
// moves the camera a little every frame, on top of that shot:
//
//   parallax  the camera trucks against the mouse cursor and swings back onto the subject, so the
//             character stays put while the world behind slides
//   drift     two slow, incommensurate sines per axis, plus a breathing dolly
//   punch     the lens tightens ~1% on every kick
//   intro     a push-in when the scene appears, a small pop on waking, a slow push-out in standby
//
// A scene scales each part with camera.life = { parallax: 1, drift: 1, punch: 1, intro: 1 } (0 turns
// that part off, life: false all of it); the user scales everything with the Camera motion setting.
// Every amount is a share of the camera-to-subject distance, so a scene of any size moves alike.

const PARALLAX_X = 0.0135; // truck per unit of cursor deflection (0.12 at the usual 9 units)
const PARALLAX_Y = 0.0055;
const DRIFT_X = 0.0039;
const DRIFT_Y = 0.0025;
const BREATH = 0.0022;
const PUNCH = 0.01; // share of the field of view a full kick takes
const INTRO = 0.07; // how much further away the intro starts
const INTRO_TIME = 1.4;
const WAKE = 0.012;
const STANDBY = 0.03;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const amount = (v) => (v === undefined || v === null || v === true ? 1 : clamp(Number(v) || 0, 0, 2));

const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _swing = new THREE.Quaternion();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');

export class CameraRig {
  constructor(camera) {
    this.camera = camera;
    this.enabled = true;
    this.motion = 1; // the user's Camera motion setting, 0..1.5
    this.pin = 0; // review: -1 holds the camera at its far left and low, 1 at its far right and high
    this.exposure = 1; // 0..1 fade for the post chain while the intro plays
    this.focus = 9; // camera-to-subject distance right now, for the depth of field
    this.life = { parallax: 1, drift: 1, punch: 1, intro: 1 };
    this.kick = new KickEnvelope(6);
    this._pos = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._fov = camera.fov;
    this._dist = 9;
    this._x = 0;
    this._y = 0;
    this._intro = 0;
    this._playing = false;
    this._moved = false;
  }

  // The framed shot to build on. `target` is the point the shot looks at (null: the point on the
  // view line nearest the world origin), `life` the scene's camera.life.
  frame(target, life) {
    const cam = this.camera;
    this._pos.copy(cam.position);
    this._quat.copy(cam.quaternion);
    this._fov = cam.fov;
    this._moved = false;
    _forward.set(0, 0, -1).applyQuaternion(cam.quaternion);
    const dist = target ? _right.copy(target).sub(cam.position).dot(_forward) : -cam.position.dot(_forward);
    this._dist = dist > 0.5 ? dist : Math.max(0.5, cam.position.length());
    this.focus = this._dist;
    const off = life === false || life === 0;
    const l = (!off && life) || {};
    this.life.parallax = off ? 0 : amount(l.parallax);
    this.life.drift = off ? 0 : amount(l.drift);
    this.life.punch = off ? 0 : amount(l.punch);
    this.life.intro = off ? 0 : amount(l.intro);
  }

  // Start the intro push-in (the scene has just appeared).
  play() {
    this._intro = 0;
    this._playing = true;
  }

  // Skip the intro (a page that loads paused shows the settled shot).
  settle() {
    this._intro = INTRO_TIME;
    this._playing = true;
  }

  // Back onto the framed shot: scenes read, and may move, a camera without this rig's offsets.
  restore() {
    if (!this._moved) return;
    this._moved = false;
    const cam = this.camera;
    cam.position.copy(this._pos);
    cam.quaternion.copy(this._quat);
    if (cam.fov !== this._fov) {
      cam.fov = this._fov;
      cam.updateProjectionMatrix();
    }
  }

  // After the scene's update(): build this frame's camera on whatever shot it left.
  apply(dt, t, audio, perf, input, follow) {
    const cam = this.camera;
    this.exposure = 1;
    this.focus = this._dist;
    const m = this.enabled ? this.motion : 0;
    if (!(m > 0)) return;
    this.kick.update(dt, t, audio, perf);
    // A scene that animates the camera itself: that is the shot from now on.
    this._pos.copy(cam.position);
    this._quat.copy(cam.quaternion);
    this._fov = cam.fov;
    this._moved = true;
    const d = this._dist;
    const life = this.life;

    // Parallax and drift: a truck along the camera's own right / up...
    const follows = follow && input && input.cursor;
    const tx = this.pin || (follows ? -clamp(input.cursor.x, -1, 1) : 0);
    const ty = this.pin || (follows ? clamp(input.cursor.y, -1, 1) : 0);
    const k = this.pin ? 1 : 1 - Math.exp(-2.5 * dt);
    this._x += (tx - this._x) * k;
    this._y += (ty - this._y) * k;
    const sx = this.pin || 0.62 * Math.sin(t * 0.113) + 0.38 * Math.sin(t * 0.071 + 1.3);
    const sy = this.pin || 0.62 * Math.sin(t * 0.089 + 2.1) + 0.38 * Math.sin(t * 0.127 + 0.4);
    const ox = (this._x * PARALLAX_X * life.parallax + sx * DRIFT_X * life.drift) * m * d;
    const oy = (this._y * PARALLAX_Y * life.parallax + sy * DRIFT_Y * life.drift) * m * d;
    if (ox !== 0 || oy !== 0) {
      _right.set(1, 0, 0).applyQuaternion(this._quat);
      _up.set(0, 1, 0).applyQuaternion(this._quat);
      cam.position.addScaledVector(_right, ox).addScaledVector(_up, oy);
      // ...then a swing back onto the subject, around the camera's own axes (no world-up
      // assumption, so a rolled or shifted shot keeps its framing).
      _euler.set(-Math.atan2(oy, Math.hypot(d, ox)), Math.atan2(ox, d), 0);
      cam.quaternion.multiply(_swing.setFromEuler(_euler));
    }

    // Dolly along the view line; positive is away from the subject.
    const intro = life.intro * m;
    const p = Math.min(1, this._intro / INTRO_TIME);
    const settled = 1 - (1 - p) * (1 - p) * (1 - p);
    const back = (INTRO * (1 - settled) + STANDBY * perf.sleep - WAKE * perf.wake) * intro
      - BREATH * perf.breath * life.drift * m;
    if (back !== 0) {
      this.focus = d + back * d;
      _forward.set(0, 0, -1).applyQuaternion(cam.quaternion);
      cam.position.addScaledVector(_forward, -back * d);
      // Backing away, the camera also rises along the bottom plane of its view: the frame's bottom
      // edge stays where the scene was composed and nothing below the bust comes into view.
      if (back > 0) {
        _up.set(0, 1, 0).applyQuaternion(cam.quaternion);
        cam.position.addScaledVector(_up, back * d * Math.tan(THREE.MathUtils.degToRad(this._fov / 2)));
      }
    }

    // The exposure comes up with the push-in.
    if (intro > 0) {
      const e = Math.min(1, this._intro / (INTRO_TIME * 0.8));
      this.exposure = 0.4 + 0.6 * e * e * (3 - 2 * e);
    }
    if (this._playing) this._intro = Math.min(INTRO_TIME, this._intro + dt);

    // Beat punch-in.
    const fov = this._fov * (1 - PUNCH * Math.min(1.2, this.kick.flash) * life.punch * m);
    if (cam.fov !== fov) {
      cam.fov = fov;
      cam.updateProjectionMatrix();
    }
  }
}
