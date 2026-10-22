import * as THREE from 'three';

// Pictures and videos as textures for the players in this folder. Each source is
// { texture, aspect, play(on), dispose() }; play(false) pauses it while the wallpaper is hidden.
// Animated GIF, WebP, APNG and AVIF play frame by frame through ImageDecoder.

const ANIMATED = { '.gif': 'image/gif', '.webp': 'image/webp', '.png': 'image/png', '.apng': 'image/apng', '.avif': 'image/avif' };
const VIDEO = /\.(mp4|webm|mov|m4v|ogv)$/i;

export function openVideo(url) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    Object.assign(video, { muted: true, loop: true, playsInline: true, preload: 'auto' });
    video.onloadeddata = () => {
      const texture = new THREE.VideoTexture(video);
      texture.colorSpace = THREE.SRGBColorSpace;
      resolve({
        texture,
        aspect: video.videoWidth / video.videoHeight || 16 / 9,
        play(on) { if (on) video.play().catch(() => {}); else video.pause(); },
        dispose() { video.pause(); video.removeAttribute('src'); video.load(); texture.dispose(); },
      });
    };
    // 3 = decode error, 4 = format not supported (MediaError codes)
    video.onerror = () => reject(new Error(video.error && video.error.code >= 3
      ? "this PC can't decode its format or codec. MP4 (H.264) and WebM videos always work."
      : `the video didn't load (${(video.error && video.error.message) || 'unknown error'}).`));
    video.src = url;
  });
}

export async function openStill(url) {
  const texture = await new THREE.TextureLoader().loadAsync(url);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, aspect: texture.image.width / texture.image.height || 1, play() {}, dispose() { texture.dispose(); } };
}

// null when the picture doesn't move (or ImageDecoder can't read it): use openStill.
export async function openAnimated(url, type) {
  if (typeof ImageDecoder === 'undefined' || !(await ImageDecoder.isTypeSupported(type))) return null;
  const res = await fetch(url);
  const decoder = new ImageDecoder({ data: res.body, type });
  await decoder.tracks.ready;
  const track = decoder.tracks.selectedTrack;
  if (!track || !track.animated) { decoder.close(); return null; }
  await decoder.completed;
  const count = track.frameCount;
  if (count < 2) { decoder.close(); return null; }
  const first = (await decoder.decode({ frameIndex: 0 })).image;
  const canvas = document.createElement('canvas');
  canvas.width = first.displayWidth;
  canvas.height = first.displayHeight;
  const g = canvas.getContext('2d');
  g.drawImage(first, 0, 0);
  let wait = Math.max(20, (first.duration || 100000) / 1000);
  first.close();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  let index = 0, playing = false, timer = 0, closed = false;
  // Frames come out of the decoder fully composited; each one stays up for its own duration.
  const next = async () => {
    timer = 0;
    if (!playing || closed) return;
    try {
      index = (index + 1) % count;
      const { image } = await decoder.decode({ frameIndex: index });
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.drawImage(image, 0, 0);
      wait = Math.max(20, (image.duration || 100000) / 1000);
      image.close();
      texture.needsUpdate = true;
    } catch {
      // a damaged frame: keep showing the last good one
    }
    if (playing && !closed) timer = setTimeout(next, wait);
  };
  return {
    texture,
    aspect: canvas.width / canvas.height || 1,
    play(on) {
      playing = on;
      if (on && !timer) timer = setTimeout(next, wait);
      if (!on) { clearTimeout(timer); timer = 0; }
    },
    dispose() { closed = true; clearTimeout(timer); decoder.close(); texture.dispose(); },
  };
}

// Any video or picture file by its name.
export async function openMedia(url, file) {
  if (VIDEO.test(file)) return openVideo(url);
  const ext = file.slice(file.lastIndexOf('.')).toLowerCase();
  return (ANIMATED[ext] && (await openAnimated(url, ANIMATED[ext]).catch(() => null))) || openStill(url);
}

// UV scale that fits a picture of `media` aspect onto a screen of `view` aspect: "cover" fills the
// screen and crops (keeping `margin` spare for parallax), "contain" shows all of it.
export function fitScale(media, view, mode, margin = 0) {
  let sx = 1, sy = 1;
  if (mode === 'contain') {
    if (media > view) sy = media / view; else sx = view / media;
  } else {
    if (media > view) sx = view / media; else sy = media / view;
    sx *= 1 - 2 * margin;
    sy *= 1 - 2 * margin;
  }
  return [sx, sy];
}
