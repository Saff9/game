// ---------------------------------------------------------------------------
// systems/hud.js — HUD + menus: stats bars, clock, apples, minimap, prompt,
// gait chip, toast, damage vignette, full-map overlay, title + death screens.
//
// createHUD(opts) with opts = { bus, survival, clock, interact, player,
// assets } — every member may be null/absent (title screen boots the HUD
// before the game systems exist). All DOM is built from one root div with an
// innerHTML template; ALL CSS lives in an injected <style> tag (fonts are
// referenced by family only; the build injects @font-face). World queries go
// through the World global for minimap features.
//
// Bus events handled (listening): 'player:damaged' -> vignette flash,
// 'daynight:phase' -> "Day N" toast on day change, 'toast' -> toast(msg),
// 'mount'/'dismount' -> gait chip visibility. Emitted: 'ui:respawn' (death
// screen "Ride again"), 'run:start' { character } (title "Begin").
// ---------------------------------------------------------------------------

function createHUD(opts) {
  const o = opts || {};
  const bus = o.bus || null;
  const emit = (name, payload) => {
    if (bus && typeof bus.emit === 'function') bus.emit(name, payload);
  };
  const num = (v, d) => {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : (d || 0);
  };

  const CSS = `
#vb-hud, #vb-hud * { box-sizing: border-box; margin: 0; padding: 0; }
#vb-hud { position: fixed; inset: 0; z-index: 30; pointer-events: none; font-family: "DM Sans", system-ui, -apple-system, sans-serif; color: #f4efe6; user-select: none; -webkit-user-select: none; }
#vb-hud kbd { display: inline-block; min-width: 1.6em; text-align: center; border: 1px solid rgba(244,239,230,0.28); border-bottom-width: 2px; border-radius: 5px; padding: 0 6px; font: 600 0.82rem "DM Sans", sans-serif; background: rgba(0,0,0,0.35); margin-right: 4px; vertical-align: 1px; }
#vb-hud .panel { background: rgba(24,28,22,0.66); border: 1px solid rgba(244,239,230,0.16); border-radius: 14px; backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); }
/* stats (left) */
#vb-stats { position: absolute; left: max(12px, env(safe-area-inset-left)); top: max(10px, env(safe-area-inset-top)); display: flex; flex-direction: column; gap: 7px; padding: 10px 12px; }
#vb-stats .row { display: flex; align-items: center; gap: 8px; }
#vb-stats .lbl { font: 500 12px "DM Sans", sans-serif; opacity: 0.85; width: 44px; }
#vb-stats .track { width: 130px; height: 8px; border-radius: 5px; background: rgba(0,0,0,0.4); overflow: hidden; flex: none; }
#vb-stats .fill { height: 100%; width: 100%; border-radius: 5px; }
#vb-stats .row.low { animation: vb-pulse 1.1s ease-in-out infinite; }
@keyframes vb-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.38; } }
/* clock + apples (top right) */
#vb-clock { position: absolute; right: max(12px, env(safe-area-inset-right)); top: max(10px, env(safe-area-inset-top)); padding: 8px 14px; text-align: right; }
#vb-clock .time { font: 600 26px "Cormorant Garamond", Georgia, serif; line-height: 1.05; }
#vb-clock .day { font: 500 12px "DM Sans", sans-serif; opacity: 0.85; }
#vb-apples { position: absolute; right: max(12px, env(safe-area-inset-right)); top: calc(max(10px, env(safe-area-inset-top)) + 92px); display: flex; align-items: center; gap: 6px; padding: 5px 12px; font: 600 13px "DM Sans", sans-serif; }
#vb-apples svg { width: 14px; height: 14px; display: block; }
/* minimap */
#vb-minimap { position: absolute; right: max(12px, env(safe-area-inset-right)); bottom: max(14px, env(safe-area-inset-bottom)); width: 148px; height: 148px; border-radius: 50%; border: 1px solid rgba(244,239,230,0.25); overflow: hidden; opacity: 0.94; }
#vb-minimap canvas { width: 100%; height: 100%; display: block; }
/* prompt / gait / hints */
#vb-prompt { position: absolute; left: 50%; bottom: 74px; transform: translateX(-50%); padding: 8px 16px; font: 500 0.95rem "DM Sans", sans-serif; white-space: nowrap; display: none; }
#vb-prompt kbd { margin-right: 8px; color: #ffd98a; }
#vb-gait { position: absolute; left: max(12px, env(safe-area-inset-left)); bottom: max(14px, env(safe-area-inset-bottom)); padding: 6px 14px; font: 600 0.9rem "DM Sans", sans-serif; color: #ffd98a; display: none; }
#vb-hint { position: absolute; left: 50%; bottom: max(14px, env(safe-area-inset-bottom)); transform: translateX(-50%); font: 500 0.78rem "DM Sans", sans-serif; opacity: 0.6; white-space: nowrap; letter-spacing: 0.02em; }
/* vignette */
#vb-vignette { position: absolute; inset: 0; opacity: 0; pointer-events: none; background: radial-gradient(ellipse at center, rgba(160,20,10,0) 42%, rgba(160,20,10,0.55) 78%, rgba(120,8,4,0.8) 100%); transition: opacity 0.6s ease; }
#vb-vignette.hit { transition: opacity 0.1s ease; opacity: 0.85; }
#vb-vignette.lowhp { animation: vb-lowhp 1.6s ease-in-out infinite; }
#vb-vignette.hit.lowhp { animation: none; }
@keyframes vb-lowhp { 0%, 100% { opacity: 0.18; } 50% { opacity: 0.45; } }
/* toast */
#vb-toast { position: absolute; left: 50%; top: max(14px, env(safe-area-inset-top)); transform: translateX(-50%); padding: 9px 18px; border-radius: 999px; font: 500 0.95rem "DM Sans", sans-serif; background: rgba(20,24,18,0.88); border: 1px solid rgba(244,239,230,0.16); opacity: 0; white-space: nowrap; transition: opacity 0.3s; }
#vb-toast.show { opacity: 1; }
/* full map */
#vb-map { position: absolute; inset: 0; display: none; align-items: center; justify-content: center; background: rgba(12,16,11,0.55); pointer-events: auto; backdrop-filter: blur(4px); -webkit-backdrop-filter: blur(4px); }
#vb-map.open { display: flex; }
#vb-map .paper { width: 70vmin; height: 70vmin; border-radius: 12px; position: relative; background: linear-gradient(160deg, #f4ead8 0%, #e8dabc 60%, #dfcfa9 100%); border: 1px solid rgba(90,70,40,0.45); box-shadow: 0 18px 60px rgba(0,0,0,0.5); overflow: hidden; }
#vb-map canvas { width: 100%; height: 100%; display: block; }
#vb-map .tip { position: absolute; left: 50%; bottom: -34px; transform: translateX(-50%); font: 500 0.8rem "DM Sans", sans-serif; color: #f4efe6; opacity: 0.75; white-space: nowrap; }
/* title / death */
#vb-title, #vb-death { position: absolute; inset: 0; display: none; flex-direction: column; align-items: center; justify-content: center; gap: 14px; text-align: center; pointer-events: auto; padding: 20px; }
#vb-title.open, #vb-death.open { display: flex; }
#vb-title { background: linear-gradient(180deg, #f4ead8 0%, #ecdfc4 55%, #e2d2ae 100%); color: #2c2317; }
#vb-title h1 { font: 600 clamp(3rem, 10vw, 5.5rem)/1 "Cormorant Garamond", Georgia, serif; letter-spacing: 0.08em; margin-left: 0.08em; }
#vb-title .sub { font: 500 clamp(0.95rem, 2.6vw, 1.15rem) "DM Sans", sans-serif; opacity: 0.75; margin-top: -6px; }
#vb-title .ver { position: absolute; top: 12px; right: 16px; font: 500 0.72rem "DM Sans", sans-serif; opacity: 0.45; }
#vb-chars { display: flex; gap: 14px; margin-top: 10px; flex-wrap: wrap; justify-content: center; }
#vb-chars button { width: min(210px, 42vw); padding: 18px 14px 14px; cursor: pointer; border-radius: 14px; border: 2px solid rgba(44,35,23,0.22); background: rgba(255,255,255,0.35); outline: 3px solid transparent; outline-offset: 3px; transition: outline-color 0.15s, transform 0.15s; font-family: "DM Sans", sans-serif; color: inherit; }
#vb-chars button.sel { outline-color: var(--vb-accent); transform: translateY(-2px); }
#vb-chars .nm { font: 600 1.25rem "DM Sans", sans-serif; }
#vb-chars .rl { font: 500 0.85rem "DM Sans", sans-serif; opacity: 0.7; margin-top: 4px; }
#vb-chars button[data-c="aryan"] { --vb-accent: #c07a2e; }
#vb-chars button[data-c="ruksana"] { --vb-accent: #7a4a8f; }
#vb-title .begin { margin-top: 14px; cursor: pointer; border: 0; border-radius: 999px; padding: 15px 46px; color: #f4ead8; font: 600 clamp(1.05rem, 3vw, 1.25rem)/1 "DM Sans", sans-serif; background: #2c2317; box-shadow: 0 6px 24px rgba(44,35,23,0.4); }
#vb-title .begin:active { transform: translateY(1px); }
#vb-title .keys { display: flex; flex-wrap: wrap; gap: 8px 14px; justify-content: center; font: 500 0.82rem "DM Sans", sans-serif; opacity: 0.65; margin-top: 8px; }
#vb-death { background: linear-gradient(180deg, rgba(64,8,6,0.88), rgba(24,6,4,0.95)); }
#vb-death h2 { font: 600 clamp(2.2rem, 8vw, 3.6rem) "Cormorant Garamond", Georgia, serif; }
#vb-death .days { font: 500 1.1rem "DM Sans", sans-serif; opacity: 0.9; }
#vb-death .days b { font-weight: 600; color: #ffd98a; }
#vb-death .again { margin-top: 12px; cursor: pointer; border: 0; border-radius: 999px; padding: 13px 40px; color: #241d10; font: 600 1.05rem/1 "DM Sans", sans-serif; background: linear-gradient(180deg, #ffe3a6, #e9b95f); }
/* touch */
body.touch #vb-hint { display: none; }
body.touch #vb-minimap { bottom: calc(max(14px, env(safe-area-inset-bottom)) + 70px); }
body.touch #vb-stats .track { width: 90px; }
#vb-hud.hidden, #vb-hud.hidden * { display: none !important; }
/* v2 veil fade support (veil lives in index.html, we just toggle it) */
#veil.hidden, #veil.gone { opacity: 0; pointer-events: none; }
`;

  // Apple icon: inline SVG (emoji avoided).
  const APPLE_SVG = '<svg viewBox="0 0 24 24"><path d="M12 7c-1.2-1.6-3.4-2-5.2-1C4.5 7.2 3.6 10 4.5 13c.9 3 3 6 5 6 .9 0 1.5-.5 2.5-.5s1.6.5 2.5.5c2 0 4.1-3 5-6 .9-3 0-5.8-2.3-7-1.8-1-4-.6-5.2 1z" fill="#c8392b"/><path d="M12 7c.2-1.8 1.3-3.2 3-3.7" stroke="#5a3d1e" stroke-width="1.6" fill="none" stroke-linecap="round"/><path d="M13 5.2c1.6-1.4 3.7-1.2 4.6-.4-1 1.5-3.1 1.7-4.6.4z" fill="#6f9c4a"/></svg>';

  const root = document.createElement('div');
  root.id = 'vb-hud';
  root.innerHTML =
    '<style>' + CSS + '</style>' +
    '<div id="vb-stats" class="panel">' +
      '<div class="row" data-s="hp"><span class="lbl">HP</span><span class="track"><span class="fill" style="background:#e0564a"></span></span></div>' +
      '<div class="row" data-s="hunger"><span class="lbl">Food</span><span class="track"><span class="fill" style="background:#d9913e"></span></span></div>' +
      '<div class="row" data-s="thirst"><span class="lbl">Water</span><span class="track"><span class="fill" style="background:#4d9bd6"></span></span></div>' +
      '<div class="row" data-s="energy"><span class="lbl">Energy</span><span class="track"><span class="fill" style="background:#7cc06c"></span></span></div>' +
    '</div>' +
    '<div id="vb-clock" class="panel"><div class="time">07:42</div><div class="day"></div></div>' +
    '<div id="vb-apples" class="panel">' + APPLE_SVG + '<span>0</span></div>' +
    '<div id="vb-res" class="panel" style="top: calc(max(10px, env(safe-area-inset-top)) + 124px);"><span style="color:#c9a36a;font-weight:700">WOOD</span><span id="vb-wood">0</span><span style="color:#9aa4ad;font-weight:700;margin-left:8px">STONE</span><span id="vb-stone">0</span></div>' +
    '<div id="vb-minimap"><canvas width="148" height="148"></canvas></div>' +
    '<div id="vb-prompt" class="panel"><kbd>E</kbd><span></span></div>' +
    '<div id="vb-gait" class="panel">Walk</div>' +
    '<div id="vb-hint">WASD move · E action · B build · Q piece · F torch · H whistle · U outfit · C camera · M map</div>' +
    '<div id="vb-custom" class="panel" style="display:none;position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);padding:18px 22px;max-width:340px;z-index:60">' +
      '<h3 style="margin:0 0 8px;font:700 16px \'DM Sans\',sans-serif">Customize Outfit</h3>' +
      '<div style="font:600 12px \'DM Sans\',sans-serif;color:#c9d4dd;margin-bottom:6px">Jacket colour</div>' +
      '<div id="vb-swatches" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px"></div>' +
      '<div style="font:11px \'DM Sans\',sans-serif;color:#8fa0ad">U — close · choice saves automatically</div>' +
    '</div>' +
    '<div id="vb-vignette"></div>' +
    '<div id="vb-toast"></div>' +
    '<div id="vb-map"><div class="paper"><canvas width="700" height="700"></canvas><div class="tip">M / Esc — close map</div></div></div>' +
    '<div id="vb-title">' +
      '<div class="ver">v3</div><h1>VALLEYBOUND</h1>' +
      '<div class="sub">an open-world survival ride</div>' +
      '<div id="vb-chars">' +
        '<button type="button" data-c="aryan" class="sel"><div class="nm">Aryan</div><div class="rl">the herder</div></button>' +
        '<button type="button" data-c="ruksana"><div class="nm">Ruksana</div><div class="rl">the wanderer</div></button>' +
      '</div>' +
      '<button type="button" class="begin">Begin</button>' +
      '<div class="keys"><span><kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> move</span><span><kbd>E</kbd> action</span><span><kbd>F</kbd> torch</span><span><kbd>H</kbd> whistle</span><span><kbd>C</kbd> camera</span><span><kbd>M</kbd> map</span></div>' +
    '</div>' +
    '<div id="vb-death"><h2>You did not survive.</h2><div class="days">Days survived: <b>1</b></div><button type="button" class="again">Ride again</button></div>';
  if (document.body) document.body.appendChild(root);

  // ---- element cache (querySelector may be absent in stubs) ----
  // ---- helpers (defined before the element cache uses them) ----
  const show = (el, on) => { if (el) el.style.display = on ? 'block' : 'none'; };
  const txt = (el, s) => { if (el) el.textContent = s; };
  const q1 = (el, sel) => (el && typeof el.querySelector === 'function' ? el.querySelector(sel) : null);
  const byId = (id) => (typeof root.querySelector === 'function' ? root.querySelector('#' + id) : null);
  const ctxOf = (el) => {
    const c = q1(el, 'canvas');
    return c && typeof c.getContext === 'function' ? c.getContext('2d') : null;
  };
  const els = {
    stats: byId('vb-stats'), clock: byId('vb-clock'), apples: byId('vb-apples'),
    minimap: byId('vb-minimap'), prompt: byId('vb-prompt'), gait: byId('vb-gait'),
    hint: byId('vb-hint'), vignette: byId('vb-vignette'), toast: byId('vb-toast'),
    map: byId('vb-map'), title: byId('vb-title'), death: byId('vb-death'),
  };
  const rows = {};
  if (els.stats && typeof els.stats.querySelectorAll === 'function') {
    for (const r of els.stats.querySelectorAll('.row')) rows[r.getAttribute('data-s')] = r;
  }
  const mmCtx = ctxOf(els.minimap), mapCtx = ctxOf(els.map);

  // ---- state ----
  let center = { x: 0, z: 0 };
  let heading = 0;                       // radians
  let gaitLabel = '';
  let promptText = null;
  let lastDay = -1;
  let mapOpen = false;
  let mmTimer = 0;                       // minimap redraw throttle

  // ---------------------------------------------------------------- toast
  let toastTimer = null;
  function toast(msg) {
    if (!els.toast) return;
    txt(els.toast, String(msg == null ? '' : msg));
    els.toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      if (els.toast) els.toast.classList.remove('show');
    }, 2600);
  }

  // ---------------------------------------------------------------- minimap
  // drawMap(ctx, size, mpp, detailed): minimap (detailed) samples terrain
  // every 8px; the full map skips the grid — its paper background does that.
  // v6: BGMI-style named locations — deterministic per cell hash so the
  // same village is always "Ashfall" etc. Prefixes + suffixes combine.
  const POI_PREFIX = ['Ash','Briar','Cedar','Dun','Elm','Fen','Gale','Hart',
    'Iron','Juniper','Kel','Larch','Moor','Nether','Oak','Pine','Quarry',
    'Ridge','Stone','Thorn','Umber','Vale','Wold','Yarrow'];
  const POI_SUFFIX = {
    hamlet: ['brook','field','haven','mill','stead','wick','hollow','reach'],
    pond: ['water','mere','pool','tarn','lake','spring'],
    grove: ['wood','thicket','shade','bough','grove'],
    den: ['fang','howl','maw','scar','hollow'],
    meadow: ['meadow','field','green','plain','pasture'],
  };
  const poiNames = new Map();       // 'cx,cz' -> name
  function poiName(cx, cz, kind) {
    const key = cx + ',' + cz;
    let n = poiNames.get(key);
    if (n) return n;
    // deterministic hash of the coords
    let hsh = ((Math.imul(cx | 0, 0x9e3779b1) ^ Math.imul(cz | 0, 0x85ebca6b)) >>> 0);
    const pre = POI_PREFIX[hsh % POI_PREFIX.length];
    const sufs = POI_SUFFIX[kind] || POI_SUFFIX.meadow;
    const suf = sufs[(hsh >>> 8) % sufs.length];
    n = pre + suf;
    // first letter of suffix uppercase -> "Ashbrook"
    n = n.charAt(0).toUpperCase() + n.slice(1);
    poiNames.set(key, n);
    return n;
  }

  function drawMap(ctx, size, mpp, detailed) {
    if (!ctx || typeof World === 'undefined' || !World.cellFeature) return;
    const r = size / 2;
    if (detailed) {
      for (let py = 0; py < size; py += 8) {
        for (let px = 0; px < size; px += 8) {
          const f = World.forestDensity ? World.forestDensity(center.x + (px - r) * mpp, center.z + (py - r) * mpp) : 0;
          ctx.fillStyle = 'rgb(' + Math.round(106 - f * 46) + ',' + Math.round(134 - f * 30) + ',' + Math.round(92 - f * 18) + ')';
          ctx.fillRect(px, py, 8, 8);
        }
      }
    }
    // features from macro cells in view
    const range = r * mpp;
    const M = World.MACRO || 256;
    const c0x = Math.floor((center.x - range) / M) - 1, c1x = Math.floor((center.x + range) / M) + 1;
    const c0z = Math.floor((center.z - range) / M) - 1, c1z = Math.floor((center.z + range) / M) + 1;
    const toPx = (wx, wz) => [r + (wx - center.x) / mpp, r + (wz - center.z) / mpp];
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const f = World.cellFeature(cx, cz);
        if (!f || !f.x) continue;
        const d = Math.hypot(f.x - center.x, f.z - center.z);
        if (d > range + (f.r || 20)) continue;
        const [px, py] = toPx(f.x, f.z);
        const pr = Math.max(2, (f.r || 12) / mpp);
        if (f.kind === 'pond') {                       // blue dot
          ctx.fillStyle = '#4d9bd6'; ctx.beginPath(); ctx.arc(px, py, pr, 0, 6.2832); ctx.fill();
        } else if (f.kind === 'hamlet') {              // tan square
          ctx.fillStyle = '#c9b078'; const s = Math.max(3, pr * 1.2); ctx.fillRect(px - s / 2, py - s / 2, s, s);
        } else if (f.kind === 'grove') {               // dark green circle
          ctx.fillStyle = '#2e5c33'; ctx.beginPath(); ctx.arc(px, py, pr, 0, 6.2832); ctx.fill();
        } else if (f.kind === 'den' && detailed && d < 120) {   // red dot, near only
          ctx.fillStyle = '#e0564a'; ctx.beginPath(); ctx.arc(px, py, 3, 0, 6.2832); ctx.fill();
        }
      }
    }
    // v6: named locations on the full map (BGMI-style)
    if (detailed) {
      ctx.font = '600 10px "DM Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = 'rgba(40,32,18,0.55)';
      ctx.fillStyle = '#f4ead8';
      for (let cx = c0x; cx <= c1x; cx++) {
        for (let cz = c0z; cz <= c1z; cz++) {
          const f = World.cellFeature(cx, cz);
          if (!f || f.kind === 'meadow') continue;
          const d = Math.hypot(f.x - center.x, f.z - center.z);
          if (d > range + (f.r || 20)) continue;
          const [px, py] = toPx(f.x, f.z);
          if (px < 30 || px > size - 30 || py < 24 || py > size - 16) continue;
          const label = poiName(cx, cz, f.kind);
          ctx.strokeText(label, px, py - 10);
          ctx.fillText(label, px, py - 10);
        }
      }
      // home marker: always "Home"
      const hfeat = World.cellFeature(0, 0);
      if (hfeat && hfeat.x) {
        const [px, py] = toPx(hfeat.x, hfeat.z);
        ctx.strokeText('Home', px, py - 10);
        ctx.fillText('Home', px, py - 10);
      }
    }
    // horse (always): brown dot + head tick, offset from player when known
    if (horsePos) {
      const [px, py] = toPx(horsePos.x, horsePos.z);
      ctx.fillStyle = '#7a4a21';
      ctx.beginPath(); ctx.arc(px, py, 3, 0, 6.2832); ctx.fill();
      ctx.fillStyle = '#5a3417';
      ctx.fillRect(px + 2, py - 4, 2, 3);
    }
    // player arrow (rotates with heading; heading 0 = north/-z)
    ctx.save();
    ctx.translate(r, r); ctx.rotate(heading);
    ctx.fillStyle = '#f4efe6';
    ctx.beginPath();
    ctx.moveTo(0, -6); ctx.lineTo(4.5, 5); ctx.lineTo(0, 2.5); ctx.lineTo(-4.5, 5);
    ctx.closePath(); ctx.fill();
    ctx.restore();
    if (!detailed) {                        // north marker (minimap only)
      ctx.fillStyle = 'rgba(244,239,230,0.9)';
      ctx.font = '700 11px "DM Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('N', r, 12);
    }
  }

  // horse position: player module exposes horsePos if it wants it drawn.
  let horsePos = (o.player && o.player.horsePos) || null;

  // v6: customization panel — U toggles, swatch click tints + saves
  const OUTFIT_COLORS = ['#8a2f2b','#2b5a8a','#2b8a4a','#8a742b','#6a3b8a',
    '#c96a2b','#3b8a8a','#8a8a8a','#22262b','#c9b458','#d95763','#4dd0e1'];
  const SW_SAVE_KEY = 'vb_outfit_color';
  let customOpen = false;
  function buildSwatches() {
    const wrap = document.getElementById('vb-swatches');
    if (!wrap) return;
    wrap.innerHTML = '';
    for (const c of OUTFIT_COLORS) {
      const b = document.createElement('button');
      b.style.cssText = 'width:30px;height:30px;border-radius:6px;border:2px solid ' +
        'rgba(255,255,255,0.25);cursor:pointer;background:' + c;
      b.onclick = () => {
        try { localStorage.setItem(SW_SAVE_KEY, c); } catch (e) {}
        applyOutfit(c);
        highlight(c);
      };
      wrap.appendChild(b);
    }
    highlight(savedOutfit());
  }
  function savedOutfit() {
    try { return localStorage.getItem(SW_SAVE_KEY) || ''; } catch (e) { return ''; }
  }
  function applyOutfit(c) {
    if (o.player && o.player.setOutfitColor) o.player.setOutfitColor(c);
  }
  function highlight(c) {
    const wrap = document.getElementById('vb-swatches');
    if (!wrap) return;
    for (const b of wrap.children) {
      b.style.outline = (b.getAttribute('style') || '').indexOf(c) >= 0
        ? '2px solid #fff' : 'none';
    }
  }
  function toggleCustom() {
    customOpen = !customOpen;
    const el = document.getElementById('vb-custom');
    if (el) el.style.display = customOpen ? 'block' : 'none';
    if (customOpen) buildSwatches();
  }
  addEventListener('keydown', (e) => {
    if (((e.key || '') || '').toLowerCase() === 'u') toggleCustom();
  });
  // apply the saved colour as soon as the player rig exists
  const applySaved = () => {
    const c = savedOutfit();
    if (c) applyOutfit(c);
  };

  // ---------------------------------------------------------------- update
  const STAT_KEYS = { hp: ['hp', 'maxHp'], hunger: ['hunger', 'maxHunger'], thirst: ['thirst', 'maxThirst'], energy: ['energy', 'maxEnergy'] };
  let outfitApplied = false;
  function update(dt) {
    if (!outfitApplied) { outfitApplied = true; applySaved(); }
    const d = num(dt);
    // -- survival bars
    const s = o.survival && o.survival.state;
    if (s) {
      for (const k in STAT_KEYS) {
        const row = rows[k];
        if (!row) continue;
        const val = num(s[STAT_KEYS[k][0]]), max = num(s[STAT_KEYS[k][1]], 100) || 100;
        const pct = Math.max(0, Math.min(100, val / max * 100));
        const fill = q1(row, '.fill');
        if (fill) fill.style.width = pct + '%';
        if (pct < 25) row.classList.add('low'); else row.classList.remove('low');
      }
      if (els.vignette) {                       // persistent low-health pulse
        if (num(s.hp) < 30) els.vignette.classList.add('lowhp');
        else els.vignette.classList.remove('lowhp');
      }
    }
    // -- clock
    const c = o.clock;
    if (c) {
      const time = q1(els.clock, '.time'), day = q1(els.clock, '.day');
      if (time) txt(time, c.clockText || '--:--');
      if (day) {
        const phase = c.phase || 'day';
        const word = phase.charAt(0).toUpperCase() + phase.slice(1);
        const glyph = phase === 'day' || phase === 'dawn' ? '☀' : '☾';
        txt(day, 'Day ' + (num(c.dayNumber, 1) || 1) + ' · ' + word + ' ' + glyph);
      }
      if (lastDay >= 0 && num(c.dayNumber, 1) !== lastDay) toast('Day ' + (num(c.dayNumber, 1) || 1));
      lastDay = num(c.dayNumber, 1);
    }
    // -- apples (player.apples or player.appleCount)
    const p = o.player;
    if (p) {
      const n = p.apples !== undefined ? p.apples : (p.appleCount !== undefined ? p.appleCount : null);
      const span = n !== null ? q1(els.apples, 'span') : null;
      if (span) txt(span, String(num(n)));
    }
    // -- v5 resources (gather.inventory)
    if (o.gather) {
      const inv = o.gather.inventory || { wood: 0, stone: 0 };
      const wEl = document.getElementById('vb-wood');
      const sEl = document.getElementById('vb-stone');
      if (wEl) txt(wEl, String(num(inv.wood)));
      if (sEl) txt(sEl, String(num(inv.stone)));
    }
    // -- prompt (interact.prompt may be a getter; strip "Press E to")
    if (o.interact) {
      let pr = '';
      try { pr = o.interact.prompt; } catch (e) { pr = ''; }
      pr = pr == null ? '' : String(pr);
      const m = pr.match(/^press\s+\S+\s+to\s+(.*)$/i);
      const label = m ? m[1] : pr;
      if (label !== promptText) {
        promptText = label;
        const span = q1(els.prompt, 'span');
        if (span) txt(span, label.charAt(0).toUpperCase() + label.slice(1));
        show(els.prompt, !!label);
      }
    }
    // -- gait chip (visible only when mounted)
    if (els.gait) {
      const mounted = p && p.state ? !!p.state.mounted : false;
      show(els.gait, mounted && !!gaitLabel);
      if (gaitLabel) txt(els.gait, gaitLabel);
    }
    // -- minimap center/heading from player, redraw at 10 Hz
    if (p && p.state) {
      if (typeof p.state.x === 'number') { center.x = p.state.x; center.z = p.state.z; }
      if (typeof p.state.heading === 'number') heading = p.state.heading;
    }
    mmTimer -= d;
    if (mmTimer <= 0) {
      mmTimer = 0.1;
      drawMap(mmCtx, 148, 1.2, true);
      if (mapOpen) drawMap(mapCtx, 700, 6, false);
    }
  }

  // ---------------------------------------------------------------- api
  function flashDamage() {
    if (!els.vignette) return;
    els.vignette.classList.add('hit');
    setTimeout(() => { if (els.vignette) els.vignette.classList.remove('hit'); }, 110);
  }

  function setPrompt(text) {
    let t = text == null ? '' : String(text);
    const m = t.match(/^press\s+\S+\s+to\s+(.*)$/i);   // strip "Press E to"
    if (m) t = m[1];
    promptText = t;                        // keep in sync for update()
    const span = q1(els.prompt, 'span');
    if (span) txt(span, t.charAt(0).toUpperCase() + t.slice(1));
    show(els.prompt, !!t);
  }

  function setGait(label) {
    gaitLabel = label == null ? '' : String(label);
    if (els.gait && gaitLabel) txt(els.gait, gaitLabel);
  }

  function setMinimapCenter(x, z) {
    center.x = num(x); center.z = num(z);
  }

  function showMap(open) {
    mapOpen = !!open;
    if (els.map) {
      if (open) els.map.classList.add('open'); else els.map.classList.remove('open');
    }
    if (mapOpen) drawMap(mapCtx, 700, 6, false);
  }

  function showDeath(days) {
    if (els.death) {
      const d = q1(els.death, '.days b');
      if (d) txt(d, String(num(days, 1)));
      els.death.classList.add('open');
    }
  }
  function hideDeath() {
    if (els.death) els.death.classList.remove('open');
  }

  // "Ride again" — emit for the game to respawn; close the overlay here.
  {
    const again = q1(els.death, '.again');
    if (again && typeof again.addEventListener === 'function') {
      again.addEventListener('click', () => { hideDeath(); emit('ui:respawn'); });
    }
  }

  // ---------------------------------------------------------------- title
  let character = 'aryan';
  let titleBound = false;
  function showTitle(onStart) {
    if (els.title) els.title.classList.add('open');
    if (titleBound) return;                 // bind listeners once ever
    titleBound = true;
    if (els.title && typeof els.title.querySelectorAll === 'function') {
      for (const b of els.title.querySelectorAll('#vb-chars button')) {
        if (typeof b.addEventListener === 'function') {
          b.addEventListener('click', () => {
            character = b.getAttribute('data-c') || 'aryan';
            for (const other of els.title.querySelectorAll('#vb-chars button')) {
              other.classList.toggle('sel', other === b);
            }
          });
        }
      }
    }
    const begin = q1(els.title, '.begin');
    if (begin && typeof begin.addEventListener === 'function') {
      begin.addEventListener('click', () => {
        hideTitle();
        if (typeof onStart === 'function') onStart(character);
        emit('run:start', { character: character });
      });
    }
  }
  function hideTitle() {
    if (els.title) els.title.classList.remove('open');
    // fade the v2 veil (owned by index.html) if present
    const veil = typeof document !== 'undefined' && document.getElementById
      ? document.getElementById('veil') : null;
    if (veil && veil.classList) veil.classList.add('hidden');
  }

  // ---------------------------------------------------------------- events
  if (bus && typeof bus.on === 'function') {
    bus.on('player:damaged', () => flashDamage());
    bus.on('toast', (msg) => toast(msg));
    bus.on('mount', () => { if (!gaitLabel) setGait('Walk'); });
    bus.on('dismount', () => setGait(''));
    bus.on('daynight:phase', () => {
      if (o.clock && lastDay >= 0 && num(o.clock.dayNumber, 1) !== lastDay) {
        toast('Day ' + (num(o.clock.dayNumber, 1) || 1));
      }
    });
  }

  // M / Esc keys (activeElement guard per spec — the game has no text
  // fields, but be safe anyway). Map overlay also closes on click.
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', (e) => {
      const k = ((e && e.key) || '').toLowerCase();
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
      if (k === 'm') showMap(!mapOpen);
      else if (k === 'escape' && mapOpen) showMap(false);
    });
  }
  if (els.map && typeof els.map.addEventListener === 'function') {
    els.map.addEventListener('click', () => showMap(false));
  }

  return {
    root: root, update: update, toast: toast,
    showDeath: showDeath, hideDeath: hideDeath,
    showTitle: showTitle, hideTitle: hideTitle,
    setPrompt: setPrompt, setGait: setGait, flashDamage: flashDamage,
    setMinimapCenter: setMinimapCenter, showMap: showMap,
  };
}
