// --view=drawlog: the GPU time of every draw call, summed by render target, object and material, so
// the part of a scene that costs the most can be named. A review tool: it needs GPU timer queries
// (Electron with --enable-webgl-draft-extensions, as mobile/scripts/bench.js starts it), and it
// times every draw on its own, which a desktop GPU answers well and a phone's tiled GPU does not.

export function install(renderer, log, { after = 240, frames = 240, top = 40 } = {}) {
  const gl = renderer.getContext();
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  if (!ext) {
    log('drawlog: no GPU timer queries here');
    return;
  }
  const draw = renderer.renderBufferDirect.bind(renderer);
  const totals = new Map(); // key -> { ms, draws }
  const pending = [];
  let frame = 0, counted = 0, said = false, drew = false;

  // Up to three named ancestors: most meshes have no name of their own, their group does.
  const nameOf = (object) => {
    const parts = [];
    for (let o = object; o && parts.length < 3; o = o.parent) if (o.name) parts.unshift(o.name);
    return parts.join('/') || `${object.type}#${object.id}`;
  };
  const shapeOf = (object, geometry) => `${object.isPoints ? 'points' : object.isInstancedMesh ? `x${object.count}` : ''}${geometry.type === 'BufferGeometry' ? '' : ` ${geometry.type.replace('Geometry', '')}`} ${geometry.attributes.position ? geometry.attributes.position.count : 0}v`;
  const kindOf = (material) => {
    const uniforms = material.uniforms ? Object.keys(material.uniforms).filter((k) => !/^(time|uTime|t)$/.test(k)).slice(0, 4).join(',') : '';
    return `${material.name || material.type}${material.name || !uniforms ? '' : `[${uniforms}]`}${material.transparent ? ' transparent' : ''}${material.blending === 2 ? ' additive' : ''}`;
  };

  renderer.renderBufferDirect = (camera, scene, geometry, material, object, group) => {
    drew = true;
    if (said || frame < after) return draw(camera, scene, geometry, material, object, group);
    const query = gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
    draw(camera, scene, geometry, material, object, group);
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    const target = renderer.getRenderTarget();
    pending.push({ query, key: `${target ? `${target.width}x${target.height}` : 'canvas'} | ${nameOf(object)}${shapeOf(object, geometry)} | ${kindOf(material)}` });
  };

  const tick = () => {
    if (!drew && !said) return requestAnimationFrame(tick); // the scene still builds, or this refresh drew nothing
    drew = false;
    frame++;
    while (pending.length && gl.getQueryParameter(pending[0].query, gl.QUERY_RESULT_AVAILABLE)) {
      const { query, key } = pending.shift();
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) {
        const sum = totals.get(key) || { ms: 0, draws: 0 };
        sum.ms += gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
        sum.draws++;
        totals.set(key, sum);
      }
      gl.deleteQuery(query);
    }
    if (frame >= after && frame < after + frames) counted++;
    if (frame < after + frames + 30 || pending.length) return requestAnimationFrame(tick);
    said = true;
    const rows = [...totals].map(([key, s]) => ({ key, ms: s.ms / counted, draws: s.draws / counted })).sort((a, b) => b.ms - a.ms);
    const all = rows.reduce((sum, r) => sum + r.ms, 0);
    log(`drawlog total ${all.toFixed(3)} ms a frame over ${counted} frames, ${rows.length} kinds of draw`);
    for (const r of rows.slice(0, top)) log(`drawlog ${r.ms.toFixed(3)} ms ${(100 * r.ms / all).toFixed(1).padStart(5)}%  x${r.draws.toFixed(1)}  ${r.key}`);
    // The same by render target: what the scene, its shadows and each stage of the picture cost.
    const byTarget = new Map();
    for (const r of rows) {
      const t = r.key.split(' | ')[0];
      byTarget.set(t, (byTarget.get(t) || 0) + r.ms);
    }
    log(`drawlog targets ${[...byTarget].sort((a, b) => b[1] - a[1]).map(([t, ms]) => `${t} ${(100 * ms / all).toFixed(1)}%`).join(', ')}`);
  };
  requestAnimationFrame(tick);
}
