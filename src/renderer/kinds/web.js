// Host for a web wallpaper someone added (scene.json type "web", page in `entry`). The page runs in a
// sandboxed frame on its own machina-web://<id> origin and stays offline (src/main/protocol.js). It hears
// the music the way Wallpaper Engine and Lively web wallpapers expect (web-bridge.js), gets the mouse
// position and its settings, and is paused while the desktop is covered. Machina draws nothing over it
// but the HUD.

const BINS = 64; // per channel, like Wallpaper Engine's audio listener
const RATE = 30; // audio updates per second

// Values of a wallpaper's properties: what it ships with, overridden by what was set in Machina.
function propertyValues(properties = {}, overrides = {}) {
  const out = {};
  for (const [key, p] of Object.entries(properties)) out[key] = key in overrides ? overrides[key] : p.value;
  return out;
}

export function createScene(ctx) {
  const { meta, renderer } = ctx;
  let options = ctx.options;
  renderer.domElement.style.display = 'none';

  const frame = document.createElement('iframe');
  frame.src = `machina-web://${meta.id}/${String(meta.entry).split('/').map(encodeURIComponent).join('/')}`;
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('allow', 'autoplay');
  frame.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;border:0;background:#000;pointer-events:none';
  document.body.prepend(frame);

  let ready = false;
  const send = (msg) => {
    if (ready && frame.contentWindow) frame.contentWindow.postMessage({ machina: 1, ...msg }, '*');
  };
  const sendProperties = () => {
    const values = propertyValues(meta.properties, options.props);
    const we = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { value: v }]));
    send({ type: 'properties', we, lively: values });
  };
  frame.addEventListener('load', () => {
    ready = true;
    sendProperties();
    // Some pages only set up their listeners once everything has loaded.
    setTimeout(sendProperties, 700);
  });

  const bins = new Array(BINS * 2).fill(0);
  let acc = 0, cursor = '';
  return {
    camera: { fov: 30 },
    draw: false,
    post: { bloom: 0 },
    setPalette() {},
    setOptions(next) {
      options = next;
      sendProperties();
    },
    setRunning(on) {
      frame.style.visibility = on ? 'visible' : 'hidden';
      send({ type: 'paused', paused: !on });
    },
    update(dt, t, audio, perf, input) {
      acc += dt;
      if (acc >= 1 / RATE) {
        acc = 0;
        // Machina's 96 log-spaced bars (35 Hz–14 kHz) resampled to 64 per channel, left then right.
        const src = audio.spectrum, n = src.length;
        for (let i = 0; i < BINS; i++) {
          const x = (i / (BINS - 1)) * (n - 1), k = Math.floor(x), f = x - k;
          const v = src[k] * (1 - f) + (src[Math.min(n - 1, k + 1)] || 0) * f;
          bins[i] = bins[i + BINS] = Math.round(v * 1000) / 1000;
        }
        send({ type: 'audio', bins });
      }
      if (input && input.cursor) {
        const x = Math.round(((input.cursor.x + 1) / 2) * innerWidth), y = Math.round(((input.cursor.y + 1) / 2) * innerHeight);
        const key = `${x},${y}`;
        if (key !== cursor) {
          cursor = key;
          send({ type: 'cursor', x, y });
        }
      }
    },
  };
}
