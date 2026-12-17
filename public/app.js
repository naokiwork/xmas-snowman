const reduceMotion = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const cv = $('#game');
  const ctx = cv.getContext('2d');
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ---------------- 状態 ----------------
  let W = 0, H = 0, DPR = 1;
  const CELL = 6;
  let cols = 0, rows = 0, depth = null;
  let snowLayer = null, sctx = null, groundCanvas = null;
  let phase = 'body'; // body → head → build → done
  let ball = null;
  let bodyCm = 0, headCm = 0;
  let dragging = false, pointer = { x: 0, y: 0 };
  let flakes = [];
  let t = 0;
  let muted = localStorage.getItem('snowman-muted') === '1';

  const MAX_CM = 120;
  const MIN_CM = { body: 32, head: 22 };
  const maxR = () => Math.min(W, H) * 0.2;
  const cmOf = (r) => Math.round((r / maxR()) * MAX_CM);

  // ---------------- 音 ----------------
  let actx = null, noiseGain = null;
  function audio() {
    if (!actx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      actx = new AC();
      // ころがす音（ざくざく）：ノイズを帯域フィルタに通して音量だけ動かす
      const len = actx.sampleRate * 2;
      const buf = actx.createBuffer(1, len, actx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (0.6 + 0.4 * Math.random());
      const src = actx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const bp = actx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1100;
      bp.Q.value = 0.7;
      noiseGain = actx.createGain();
      noiseGain.gain.value = 0;
      src.connect(bp).connect(noiseGain).connect(actx.destination);
      src.start();
    }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }

  // スマホでは「指を離したとき」がはじめての操作として扱われるので、そこで音を使えるようにする（iOS Safari / Android Chrome）
  {
    const evs = ['pointerup', 'touchend', 'click', 'keydown'];
    const unlockAudio = () => {
      audio();
      if (!actx) return;
      try {
        // 古い iOS は無音を一度鳴らすと音が出せるようになる
        const s = actx.createBufferSource();
        s.buffer = actx.createBuffer(1, 1, 22050);
        s.connect(actx.destination);
        s.start(0);
      } catch { /* 鳴らせなくても続ける */ }
      if (actx.state === 'running') evs.forEach((t) => removeEventListener(t, unlockAudio, true));
    };
    evs.forEach((t) => addEventListener(t, unlockAudio, { capture: true, passive: true }));
  }
  function tone(freq, len = 0.3, type = 'sine', vol = 0.15, slide = 0) {
    if (muted) return;
    const c = audio();
    if (!c) return;
    const t0 = c.currentTime;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * slide), t0 + len);
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
    o.connect(g).connect(c.destination);
    o.start(t0);
    o.stop(t0 + len + 0.02);
  }
  const chime = () => [784, 988, 1175, 1568].forEach((f, i) => setTimeout(() => tone(f, 0.9, 'sine', 0.08), i * 90));
  const thud = () => tone(140, 0.35, 'sine', 0.35, 0.5);
  const boing = () => tone(320, 0.4, 'triangle', 0.12, 1.8);

  // ---------------- 雪原 ----------------
  function makeGround() {
    groundCanvas = document.createElement('canvas');
    groundCanvas.width = W;
    groundCanvas.height = H;
    const g = groundCanvas.getContext('2d');
    g.fillStyle = '#6e8a5a';
    g.fillRect(0, 0, W, H);
    for (let i = 0; i < (W * H) / 900; i++) {
      g.fillStyle = Math.random() < 0.5 ? 'rgba(60,85,45,.35)' : 'rgba(120,100,70,.25)';
      g.beginPath();
      g.ellipse(rand(0, W), rand(0, H), rand(4, 18), rand(3, 10), rand(0, 3), 0, Math.PI * 2);
      g.fill();
    }
  }
  function resetField() {
    cols = Math.ceil(W / CELL);
    rows = Math.ceil(H / CELL);
    depth = new Float32Array(cols * rows);
    for (let i = 0; i < depth.length; i++) depth[i] = rand(0.8, 1);
    snowLayer = document.createElement('canvas');
    snowLayer.width = W;
    snowLayer.height = H;
    sctx = snowLayer.getContext('2d');
    sctx.fillStyle = '#f7fbff';
    sctx.fillRect(0, 0, W, H);
    for (let i = 0; i < (W * H) / 400; i++) {
      sctx.fillStyle = Math.random() < 0.7 ? 'rgba(190,210,235,.35)' : 'rgba(255,255,255,.9)';
      sctx.beginPath();
      sctx.arc(rand(0, W), rand(0, H), rand(0.5, 2.2), 0, Math.PI * 2);
      sctx.fill();
    }
  }

  // 雪玉の表面の模様（球の上の点）。ころがると回転させる
  function newBall(r) {
    const specks = [];
    for (let i = 0; i < 34; i++) {
      const u = rand(-1, 1), a = rand(0, Math.PI * 2), s = Math.sqrt(1 - u * u);
      specks.push([s * Math.cos(a), s * Math.sin(a), u]);
    }
    return { x: W / 2, y: H * 0.58, vx: 0, vy: 0, r, specks };
  }
  function rotateSpecks(b, ax, ay, ang) {
    // 軸 (ax, ay, 0) まわりに ang だけ回す（ロドリゲスの回転公式）
    const c = Math.cos(ang), s = Math.sin(ang), k = 1 - c;
    for (const p of b.specks) {
      const [x, y, z] = p;
      const dot = ax * x + ay * y;
      p[0] = x * c + (ay * z) * s + ax * dot * k;
      p[1] = y * c + (-ax * z) * s + ay * dot * k;
      p[2] = z * c + (ax * y - ay * x) * s;
    }
  }

  function stepRoll() {
    const b = ball;
    const heavy = 1 + b.r / 60;
    if (dragging) {
      b.vx += ((pointer.x - b.x) * 0.012) / heavy;
      b.vy += ((pointer.y - b.y) * 0.012) / heavy;
      b.vx *= 0.9;
      b.vy *= 0.9;
    } else {
      b.vx *= 0.95;
      b.vy *= 0.95;
    }
    const sp = Math.hypot(b.vx, b.vy);
    if (sp > 14) { b.vx *= 14 / sp; b.vy *= 14 / sp; }
    b.x += b.vx;
    b.y += b.vy;
    if (b.x < b.r) { b.x = b.r; b.vx = Math.abs(b.vx) * 0.5; }
    if (b.x > W - b.r) { b.x = W - b.r; b.vx = -Math.abs(b.vx) * 0.5; }
    if (b.y < b.r) { b.y = b.r; b.vy = Math.abs(b.vy) * 0.5; }
    if (b.y > H - b.r) { b.y = H - b.r; b.vy = -Math.abs(b.vy) * 0.5; }

    const speed = Math.hypot(b.vx, b.vy);
    let picked = 0;
    if (speed > 0.25) {
      rotateSpecks(b, -b.vy / speed, b.vx / speed, speed / b.r);
      // 接している部分の雪を拾う
      const cr = b.r * 0.62;
      const c0 = Math.max(0, Math.floor((b.x - cr) / CELL)), c1 = Math.min(cols - 1, Math.floor((b.x + cr) / CELL));
      const r0 = Math.max(0, Math.floor((b.y - cr) / CELL)), r1 = Math.min(rows - 1, Math.floor((b.y + cr) / CELL));
      for (let ry = r0; ry <= r1; ry++) {
        for (let cx = c0; cx <= c1; cx++) {
          const dx = (cx + 0.5) * CELL - b.x, dy = (ry + 0.5) * CELL - b.y;
          if (dx * dx + dy * dy > cr * cr) continue;
          const i = ry * cols + cx;
          const take = Math.min(depth[i], 0.5);
          depth[i] -= take;
          picked += take;
        }
      }
      if (picked > 0 && b.r < maxR()) {
        const area = Math.PI * b.r * b.r + picked * CELL * CELL * 0.1;
        b.r = Math.min(maxR(), Math.sqrt(area / Math.PI));
      }
      // 雪の層を削って地面を見せる
      sctx.save();
      sctx.globalCompositeOperation = 'destination-out';
      const g = sctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, cr);
      g.addColorStop(0, 'rgba(0,0,0,.55)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      sctx.fillStyle = g;
      sctx.beginPath();
      sctx.arc(b.x, b.y, cr, 0, Math.PI * 2);
      sctx.fill();
      sctx.restore();
    }
    if (noiseGain && actx) {
      const vol = muted ? 0 : Math.min(0.16, picked * 0.04 + speed * 0.004);
      noiseGain.gain.setTargetAtTime(vol, actx.currentTime, 0.05);
    }

    // 降ってくる雪で少しずつ元にもどる
    for (let k = 0; k < 40; k++) {
      const i = (Math.random() * depth.length) | 0;
      if (depth[i] < 1) {
        depth[i] = Math.min(1, depth[i] + 0.05);
        sctx.fillStyle = 'rgba(247,251,255,.3)';
        sctx.beginPath();
        sctx.arc(((i % cols) + 0.5) * CELL, (((i / cols) | 0) + 0.5) * CELL, CELL * 0.9, 0, Math.PI * 2);
        sctx.fill();
      }
    }
    updateMeter();
  }

  function drawBall(g, x, y, r, specks) {
    const grad = g.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.6, '#eef4fa');
    grad.addColorStop(1, '#bccfe2');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
    if (specks) {
      for (const [px, py, pz] of specks) {
        if (pz <= 0) continue;
        g.fillStyle = `rgba(140,165,190,${(pz * 0.55).toFixed(2)})`;
        g.beginPath();
        g.arc(x + px * r * 0.95, y + py * r * 0.95, Math.max(0.8, r * 0.045 * (0.4 + pz)), 0, Math.PI * 2);
        g.fill();
      }
    }
    g.strokeStyle = 'rgba(150,175,200,.5)';
    g.lineWidth = 1;
    g.stroke();
  }

  function drawRoll() {
    ctx.drawImage(groundCanvas, 0, 0);
    ctx.drawImage(snowLayer, 0, 0);
    const b = ball;
    ctx.fillStyle = 'rgba(40,70,110,.18)';
    ctx.beginPath();
    ctx.ellipse(b.x + b.r * 0.22, b.y + b.r * 0.3, b.r * 0.95, b.r * 0.8, 0, 0, Math.PI * 2);
    ctx.fill();
    drawBall(ctx, b.x, b.y, b.r, b.specks);
    if (!dragging && phase !== 'build' && t < 400) {
      // 最初だけ「ここをドラッグ」の案内
      const a = 0.5 + 0.5 * Math.sin(t * 0.08);
      ctx.fillStyle = `rgba(42,111,219,${(0.25 + a * 0.35).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r + 12 + a * 8, 0, Math.PI * 2);
      ctx.lineWidth = 3;
      ctx.strokeStyle = ctx.fillStyle;
      ctx.stroke();
    }
  }

  function updateMeter() {
    const cm = cmOf(ball.r);
    $('#meterText').textContent = `直径 ${cm}cm`;
    $('#meterBar').style.width = `${(cm / MAX_CM) * 100}%`;
    $('#btnGo').disabled = cm < MIN_CM[phase];
  }

  // ---------------- 組み立て・飾りつけ ----------------
  const DECOR = [
    ['eyes', '目', [['石ころ', 'coal'], ['キラキラ', 'sparkle'], ['にっこり', 'happy'], ['ねむい', 'sleepy']]],
    ['nose', '鼻', [['にんじん', 'carrot'], ['まる', 'button'], ['なし', 'none']]],
    ['mouth', '口', [['にっこり', 'smile'], ['おどろき', 'oh'], ['にやり', 'smirk']]],
    ['hat', '帽子', [['シルクハット', 'top'], ['ニット帽', 'knit'], ['サンタ帽', 'santa'], ['バケツ', 'bucket'], ['なし', 'none']]],
    ['scarf', 'マフラー', [['赤', 'red'], ['緑', 'green'], ['青', 'blue'], ['しましま', 'stripe'], ['なし', 'none']]],
    ['arms', 'うで', [['えだ', 'twig'], ['てぶくろ', 'mitten'], ['なし', 'none']]],
    ['buttons', 'ボタン', [['あり', 'on'], ['なし', 'none']]],
    ['cheeks', 'ほっぺ', [['あり', 'on'], ['なし', 'none']]],
  ];
  const look = { eyes: 'coal', nose: 'carrot', mouth: 'smile', hat: 'top', scarf: 'red', arms: 'twig', buttons: 'on', cheeks: 'on' };
  const SCARF = { red: ['#e63946', '#b81d2b'], green: ['#2a9d5c', '#1f7a45'], blue: ['#2a6fdb', '#1d4fa0'], stripe: ['#e63946', '#ffffff'] };

  const sm = { wobble: 0, wobbleV: 0, headY: 0, headV: 0, landed: false, puffs: [] };

  function buildLayout() {
    const top = ($('#hud').getBoundingClientRect().bottom || 100) + 16;
    const decorH = $('#decor').hidden ? 0 : $('#decor').getBoundingClientRect().height;
    const groundY = H - decorH - Math.min(40, H * 0.05);
    const avail = groundY - top;
    const totalCm = bodyCm + headCm * 0.9 + headCm * 0.75; // 帽子のぶんも少し
    const s = Math.min((avail * 0.95) / totalCm, (W * 0.62) / bodyCm);
    return { groundY, Rb: (bodyCm / 2) * s, Rh: (headCm / 2) * s, x: W / 2, top };
  }

  function drawScene(g, w, h, groundY, time) {
    const sky = g.createLinearGradient(0, 0, 0, groundY);
    sky.addColorStop(0, '#8ecbff');
    sky.addColorStop(1, '#e8f4ff');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#fff3b0';
    g.beginPath();
    g.arc(w * 0.85, h * 0.2, Math.min(w, h) * 0.05, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#e3effa';
    g.beginPath();
    g.moveTo(0, groundY - h * 0.08);
    g.quadraticCurveTo(w * 0.3, groundY - h * 0.16, w * 0.55, groundY - h * 0.07);
    g.quadraticCurveTo(w * 0.8, groundY - h * 0.13, w, groundY - h * 0.06);
    g.lineTo(w, groundY);
    g.lineTo(0, groundY);
    g.fill();
    const pine = (x, s) => {
      g.fillStyle = '#2e6b4f';
      for (let k = 0; k < 3; k++) {
        const yy = groundY - s * (0.35 + k * 0.28);
        g.beginPath();
        g.moveTo(x, yy - s * 0.38);
        g.lineTo(x - s * (0.32 - k * 0.06), yy);
        g.lineTo(x + s * (0.32 - k * 0.06), yy);
        g.fill();
      }
      g.fillStyle = '#fff';
      g.beginPath();
      g.moveTo(x, groundY - s * 1.29);
      g.lineTo(x - s * 0.1, groundY - s * 1.12);
      g.lineTo(x + s * 0.1, groundY - s * 1.12);
      g.fill();
    };
    const ps = Math.min(h * 0.28, w * 0.3);
    pine(w * 0.1, ps * 0.9);
    pine(w * 0.9, ps);
    pine(w * 0.78, ps * 0.6);
    g.fillStyle = '#ffffff';
    g.fillRect(0, groundY, w, h - groundY);
    g.fillStyle = 'rgba(180,205,230,.35)';
    g.fillRect(0, groundY, w, 3);
    for (const f of flakes) {
      g.fillStyle = 'rgba(255,255,255,.9)';
      g.beginPath();
      g.arc(f.x * w, ((f.y + (reduceMotion ? 0 : time) * f.v) % 1.05) * h, f.s, 0, Math.PI * 2);
      g.fill();
    }
  }

  function drawSnowman(g, x, groundY, Rb, Rh, ang, headDY, time) {
    g.fillStyle = 'rgba(60,90,130,.18)';
    g.beginPath();
    g.ellipse(x, groundY, Rb * 1.05, Rb * 0.16, 0, 0, Math.PI * 2);
    g.fill();
    g.save();
    g.translate(x, groundY);
    g.rotate(ang);
    const by = -Rb * 0.96;
    const hy = -Rb * 1.88 - Rh * 0.86 + headDY;
    const neckY = -Rb * 1.88 + headDY * 0.2;

    // うで（体の後ろ）
    if (look.arms !== 'none') {
      for (const side of [-1, 1]) {
        const x0 = side * Rb * 0.7, y0 = by - Rb * 0.45;
        const x1 = side * Rb * 1.55, y1 = by - Rb * (side < 0 ? 0.95 : 1.15) + Math.sin(time * 0.05 + side) * Rb * 0.04;
        g.strokeStyle = '#6b4226';
        g.lineCap = 'round';
        g.lineWidth = Math.max(2, Rb * 0.06);
        g.beginPath();
        g.moveTo(x0, y0);
        g.lineTo(x1, y1);
        const mx = x0 + (x1 - x0) * 0.65, my = y0 + (y1 - y0) * 0.65;
        g.moveTo(mx, my);
        g.lineTo(mx + side * Rb * 0.12, my - Rb * 0.25);
        g.stroke();
        if (look.arms === 'mitten') {
          g.fillStyle = '#c1121f';
          g.beginPath();
          g.ellipse(x1, y1, Rb * 0.14, Rb * 0.12, 0, 0, Math.PI * 2);
          g.fill();
          g.beginPath();
          g.ellipse(x1 - side * Rb * 0.08, y1 - Rb * 0.1, Rb * 0.06, Rb * 0.05, 0, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = '#fff';
          g.fillRect(x1 - side * Rb * 0.18 - Rb * 0.05, y1 - Rb * 0.04, Rb * 0.1, Rb * 0.12);
        }
      }
    }

    drawBall(g, 0, by, Rb);
    if (look.buttons === 'on') {
      g.fillStyle = '#2b2b2b';
      [-0.5, -0.15, 0.2].forEach((k) => {
        g.beginPath();
        g.arc(0, by + Rb * k, Math.max(1.5, Rb * 0.065), 0, Math.PI * 2);
        g.fill();
      });
    }

    drawBall(g, 0, hy, Rh);

    // マフラー
    if (look.scarf !== 'none') {
      const [c1, c2] = SCARF[look.scarf];
      const sw = Rh * 1.05, sh = Rh * 0.24;
      const sy = neckY - Rh * 0.08;
      const tail = (k) => {
        g.save();
        g.translate(Rh * 0.42, sy + sh * 0.3);
        g.rotate(0.12 + Math.sin(time * 0.06) * 0.08 - ang * 1.5);
        g.fillStyle = k ? c2 : c1;
        g.fillRect(-Rh * 0.16, 0, Rh * 0.32, Rh * 0.95);
        if (look.scarf === 'stripe') {
          g.fillStyle = c2;
          for (let i = 0; i < 4; i++) g.fillRect(-Rh * 0.16, Rh * (0.12 + i * 0.22), Rh * 0.32, Rh * 0.09);
        }
        g.fillStyle = look.scarf === 'stripe' ? c1 : c2;
        for (let i = 0; i < 4; i++) g.fillRect(-Rh * 0.16 + i * Rh * 0.085, Rh * 0.95, Rh * 0.045, Rh * 0.12);
        g.restore();
      };
      tail(0);
      g.fillStyle = c1;
      g.beginPath();
      g.ellipse(0, sy, sw, sh, 0, 0, Math.PI * 2);
      g.fill();
      if (look.scarf === 'stripe') {
        g.save();
        g.beginPath();
        g.ellipse(0, sy, sw, sh, 0, 0, Math.PI * 2);
        g.clip();
        g.fillStyle = c2;
        for (let i = -6; i < 7; i++) g.fillRect(i * Rh * 0.22, sy - sh, Rh * 0.09, sh * 2);
        g.restore();
      } else {
        g.fillStyle = 'rgba(0,0,0,.12)';
        g.beginPath();
        g.ellipse(0, sy + sh * 0.35, sw * 0.9, sh * 0.45, 0, 0, Math.PI);
        g.fill();
      }
    }

    // 顔
    const ex = Rh * 0.33, ey = hy - Rh * 0.18, er = Math.max(1.6, Rh * 0.1);
    g.fillStyle = '#222';
    g.strokeStyle = '#222';
    g.lineCap = 'round';
    g.lineWidth = Math.max(1.5, Rh * 0.07);
    for (const s of [-1, 1]) {
      const cx = s * ex;
      if (look.eyes === 'coal') {
        g.beginPath(); g.arc(cx, ey, er, 0, Math.PI * 2); g.fill();
      } else if (look.eyes === 'sparkle') {
        g.beginPath(); g.ellipse(cx, ey, er * 1.15, er * 1.4, 0, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#fff';
        g.beginPath(); g.arc(cx - er * 0.35, ey - er * 0.45, er * 0.42, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.arc(cx + er * 0.35, ey + er * 0.4, er * 0.2, 0, Math.PI * 2); g.fill();
        g.fillStyle = '#222';
      } else if (look.eyes === 'happy') {
        g.beginPath(); g.arc(cx, ey + er * 0.5, er * 1.1, Math.PI * 1.15, Math.PI * 1.85); g.stroke();
      } else {
        g.beginPath(); g.moveTo(cx - er, ey); g.lineTo(cx + er, ey); g.stroke();
      }
    }
    if (look.cheeks === 'on') {
      g.fillStyle = 'rgba(255,140,160,.45)';
      for (const s of [-1, 1]) {
        g.beginPath(); g.ellipse(s * Rh * 0.55, hy + Rh * 0.12, Rh * 0.14, Rh * 0.09, 0, 0, Math.PI * 2); g.fill();
      }
    }
    const my = hy + Rh * 0.38;
    g.fillStyle = '#222';
    if (look.mouth === 'smile') {
      for (let i = -2; i <= 2; i++) {
        const a = Math.PI / 2 + i * 0.32;
        g.beginPath();
        g.arc(Math.cos(a) * Rh * 0.32, hy + Rh * 0.1 + Math.sin(a) * Rh * 0.32, Math.max(1.2, Rh * 0.05), 0, Math.PI * 2);
        g.fill();
      }
    } else if (look.mouth === 'oh') {
      g.lineWidth = Math.max(1.5, Rh * 0.06);
      g.beginPath(); g.ellipse(0, my, Rh * 0.1, Rh * 0.13, 0, 0, Math.PI * 2); g.stroke();
    } else {
      g.lineWidth = Math.max(1.5, Rh * 0.06);
      g.beginPath(); g.moveTo(-Rh * 0.22, my); g.quadraticCurveTo(Rh * 0.05, my + Rh * 0.14, Rh * 0.3, my - Rh * 0.08); g.stroke();
    }
    if (look.nose === 'carrot') {
      g.fillStyle = '#f77f00';
      g.beginPath();
      g.moveTo(0, hy - Rh * 0.02);
      g.lineTo(Rh * 0.78, hy + Rh * 0.12);
      g.lineTo(0, hy + Rh * 0.18);
      g.closePath();
      g.fill();
      g.strokeStyle = 'rgba(160,70,0,.5)';
      g.lineWidth = Math.max(1, Rh * 0.025);
      g.beginPath();
      g.moveTo(Rh * 0.25, hy + Rh * 0.03); g.lineTo(Rh * 0.3, hy + Rh * 0.12);
      g.moveTo(Rh * 0.48, hy + Rh * 0.07); g.lineTo(Rh * 0.52, hy + Rh * 0.13);
      g.stroke();
    } else if (look.nose === 'button') {
      g.fillStyle = '#f77f00';
      g.beginPath(); g.arc(0, hy + Rh * 0.08, Rh * 0.11, 0, Math.PI * 2); g.fill();
    }

    // 帽子
    const hb = hy - Rh * 0.78;
    g.save();
    g.translate(0, hb);
    if (look.hat === 'top') {
      g.rotate(-0.12);
      g.fillStyle = '#222';
      g.fillRect(-Rh * 0.52, -Rh * 0.95, Rh * 1.04, Rh * 0.95);
      g.fillStyle = '#c1121f';
      g.fillRect(-Rh * 0.52, -Rh * 0.3, Rh * 1.04, Rh * 0.16);
      g.fillStyle = '#222';
      g.beginPath(); g.ellipse(0, 0, Rh * 0.85, Rh * 0.12, 0, 0, Math.PI * 2); g.fill();
    } else if (look.hat === 'knit') {
      g.fillStyle = '#2a6fdb';
      g.beginPath(); g.ellipse(0, -Rh * 0.05, Rh * 0.78, Rh * 0.7, 0, Math.PI, 0); g.fill();
      g.fillStyle = '#e9f1fb';
      g.fillRect(-Rh * 0.82, -Rh * 0.12, Rh * 1.64, Rh * 0.24);
      g.fillStyle = '#fff';
      g.beginPath(); g.arc(0, -Rh * 0.8, Rh * 0.18, 0, Math.PI * 2); g.fill();
    } else if (look.hat === 'santa') {
      g.fillStyle = '#d62839';
      g.beginPath();
      g.moveTo(-Rh * 0.72, 0);
      g.quadraticCurveTo(-Rh * 0.2, -Rh * 1.3, Rh * 0.85, -Rh * 0.65);
      g.lineTo(Rh * 0.72, 0);
      g.fill();
      g.fillStyle = '#fff';
      g.fillRect(-Rh * 0.8, -Rh * 0.14, Rh * 1.6, Rh * 0.26);
      g.beginPath(); g.arc(Rh * 0.88, -Rh * 0.62, Rh * 0.16, 0, Math.PI * 2); g.fill();
    } else if (look.hat === 'bucket') {
      g.rotate(0.18);
      g.fillStyle = '#6c8aa8';
      g.beginPath();
      g.moveTo(-Rh * 0.62, 0); g.lineTo(-Rh * 0.45, -Rh * 0.8); g.lineTo(Rh * 0.45, -Rh * 0.8); g.lineTo(Rh * 0.62, 0);
      g.fill();
      g.fillStyle = '#8fa9c3';
      g.fillRect(-Rh * 0.66, -Rh * 0.1, Rh * 1.32, Rh * 0.14);
      g.strokeStyle = '#4f6984';
      g.lineWidth = Math.max(1, Rh * 0.04);
      g.beginPath(); g.arc(0, -Rh * 0.5, Rh * 0.5, Math.PI * 1.1, Math.PI * 1.9); g.stroke();
    }
    g.restore();
    g.restore();
  }

  function stepBuild() {
    // 頭が落ちてきて体の上でぽよんと止まる
    if (!sm.landed) {
      sm.headV += 1.1;
      sm.headY += sm.headV;
      if (sm.headY >= 0) {
        sm.headY = 0;
        if (Math.abs(sm.headV) < 3) {
          sm.landed = true;
          sm.headV = 0;
        } else {
          if (sm.headV > 8) { thud(); puff(); sm.wobbleV += (Math.random() < 0.5 ? -1 : 1) * 0.02; }
          sm.headV = -sm.headV * 0.32;
        }
      }
    }
    sm.wobbleV += -sm.wobble * 0.03 - sm.wobbleV * 0.045;
    sm.wobble += sm.wobbleV;
    for (const p of sm.puffs) { p.x += p.vx; p.y += p.vy; p.vy += 0.12; p.life -= 0.02; }
    sm.puffs = sm.puffs.filter((p) => p.life > 0);
  }
  function puff() {
    const L = buildLayout();
    const ny = L.groundY - L.Rb * 1.88;
    for (let i = 0; i < 18; i++) {
      sm.puffs.push({ x: L.x + rand(-L.Rh, L.Rh), y: ny, vx: rand(-2.5, 2.5), vy: rand(-3, -0.5), r: rand(2, 5), life: 1 });
    }
  }

  function drawBuild() {
    const L = buildLayout();
    drawScene(ctx, W, H, L.groundY, t);
    drawSnowman(ctx, L.x, L.groundY, L.Rb, L.Rh, sm.wobble, sm.headY, t);
    for (const p of sm.puffs) {
      ctx.fillStyle = `rgba(255,255,255,${p.life.toFixed(2)})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); ctx.fill();
    }
  }

  // ---------------- 進行 ----------------
  function setHud(title, sub) {
    $('#phaseTitle').textContent = title;
    $('#phaseSub').textContent = sub;
  }

  function startRoll(which) {
    phase = which;
    resetField();
    ball = newBall(maxR() * 0.1);
    t = 0;
    $('#btnGo').hidden = false;
    $('#btnGo').disabled = true;
    if (which === 'body') setHud('① 体をつくろう', '雪玉をドラッグしてころがすと、雪がついて大きくなるよ');
    else setHud('② 頭をつくろう', `体は直径${bodyCm}cm。体より小さめがバランス◎`);
    updateMeter();
  }

  $('#btnGo').addEventListener('click', () => {
    const cm = cmOf(ball.r);
    if (noiseGain && actx) noiseGain.gain.setTargetAtTime(0, actx.currentTime, 0.05);
    chime();
    if (phase === 'body') {
      bodyCm = cm;
      toast('体ができた！⛄ つぎは頭');
      startRoll('head');
    } else if (phase === 'head') {
      headCm = cm;
      if (headCm > bodyCm) {
        [bodyCm, headCm] = [headCm, bodyCm];
        setTimeout(() => toast('大きいほうを下にしたよ'), 300);
      }
      startBuild();
    }
  });

  function startBuild() {
    phase = 'build';
    dragging = false;
    $('#btnGo').hidden = true;
    $('#decor').hidden = false;
    $('#btnSound').hidden = true;
    $('.meter').hidden = true;
    setHud('③ 飾りつけしよう', '雪だるまをタップするとゆれるよ');
    sm.wobble = 0;
    sm.wobbleV = 0;
    sm.headY = -H;
    sm.headV = 0;
    sm.landed = false;
    sm.puffs = [];
  }

  // 飾りつけパネル
  const rowsEl = $('#decorRows');
  DECOR.forEach(([key, label, options]) => {
    const row = document.createElement('div');
    row.className = 'drow';
    const b = document.createElement('b');
    b.textContent = label;
    const opts = document.createElement('div');
    opts.className = 'opts';
    options.forEach(([name, val]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'opt';
      btn.textContent = name;
      btn.dataset.key = key;
      btn.dataset.val = val;
      btn.addEventListener('click', () => {
        look[key] = val;
        syncDecor();
        sm.wobbleV += 0.012;
        tone(880 + Math.random() * 300, 0.15, 'sine', 0.06);
      });
      opts.appendChild(btn);
    });
    row.append(b, opts);
    rowsEl.appendChild(row);
  });
  function syncDecor() {
    rowsEl.querySelectorAll('.opt').forEach((btn) => btn.setAttribute('aria-pressed', String(look[btn.dataset.key] === btn.dataset.val)));
  }
  syncDecor();
  $('#btnRandom').addEventListener('click', () => {
    DECOR.forEach(([key, , options]) => { look[key] = options[(Math.random() * options.length) | 0][1]; });
    syncDecor();
    sm.wobbleV += 0.03;
    boing();
  });

  // 完成
  let doneCanvas = null;
  function renderDone() {
    const w = 900, h = 1125;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    const groundY = h * 0.8;
    drawScene(g, w, h, groundY, 120);
    const totalCm = bodyCm + headCm * 0.9 + headCm * 0.75;
    const s = Math.min((groundY - h * 0.2) / totalCm, (w * 0.6) / bodyCm);
    drawSnowman(g, w / 2, groundY, (bodyCm / 2) * s, (headCm / 2) * s, 0, 0, 120);
    const name = $('#snowName').value.trim();
    g.textAlign = 'center';
    g.fillStyle = '#1f2f45';
    g.font = 'bold 64px "Hiragino Maru Gothic ProN", "M PLUS Rounded 1c", sans-serif';
    g.fillText(name ? `${name}` : 'わたしの雪だるま', w / 2, 110);
    g.font = 'bold 40px "Hiragino Maru Gothic ProN", "M PLUS Rounded 1c", sans-serif';
    g.fillStyle = '#2a6fdb';
    g.fillText(`高さ 約${heightCm()}cm ⛄`, w / 2, h - 90);
    g.font = '28px sans-serif';
    g.fillStyle = 'rgba(31,47,69,.55)';
    g.fillText('雪だるまころがし', w / 2, h - 40);
    doneCanvas = c;
    $('#doneImg').src = c.toDataURL('image/png');
  }
  const heightCm = () => Math.round(bodyCm + headCm * 0.92);

  $('#btnFinish').addEventListener('click', () => {
    chime();
    renderDone();
    $('#doneText').innerHTML = '';
    $('#doneText').append(`体 ${bodyCm}cm ＋ 頭 ${headCm}cm で、`, document.createElement('br'), `高さ 約${heightCm()}cm の雪だるまができました！`);
    $('#doneModal').hidden = false;
  });
  $('#snowName').addEventListener('input', () => renderDone());
  $('#btnBack').addEventListener('click', () => { $('#doneModal').hidden = true; });
  $('#btnAgain').addEventListener('click', () => {
    $('#doneModal').hidden = true;
    $('#decor').hidden = true;
    $('#btnSound').hidden = false;
    $('.meter').hidden = false;
    $('#snowName').value = '';
    startRoll('body');
  });
  $('#btnSave').addEventListener('click', () => {
    const a = document.createElement('a');
    a.href = doneCanvas.toDataURL('image/png');
    a.download = `snowman-${Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });
  $('#btnShare').addEventListener('click', async () => {
    const text = `雪だるまをつくったよ⛄ 高さ 約${heightCm()}cm！\n${location.origin}`;
    try {
      const blob = await new Promise((r) => doneCanvas.toBlob(r, 'image/png'));
      const file = new File([blob], 'snowman.png', { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], text });
        return;
      }
      if (navigator.share) { await navigator.share({ text }); return; }
      await navigator.clipboard.writeText(text);
      toast('シェア用の文章をコピーしました');
    } catch { /* キャンセル */ }
  });

  // ---------------- 入力 ----------------
  cv.addEventListener('pointerdown', (e) => {
    audio();
    if (phase === 'build') {
      const L = buildLayout();
      const inside = Math.abs(e.clientX - L.x) < L.Rb * 1.2 && e.clientY > L.groundY - L.Rb * 2 - L.Rh * 2.6 && e.clientY < L.groundY;
      if (inside) {
        sm.wobbleV += (e.clientX < L.x ? 1 : -1) * 0.035;
        boing();
        if (navigator.vibrate) navigator.vibrate(10);
      }
      return;
    }
    dragging = true;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    try { cv.setPointerCapture(e.pointerId); } catch { /* 取れなくても動く */ }
  });
  cv.addEventListener('pointermove', (e) => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
  });
  const up = () => {
    dragging = false;
    if (noiseGain && actx) noiseGain.gain.setTargetAtTime(0, actx.currentTime, 0.08);
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);

  $('#btnSound').addEventListener('click', () => {
    muted = !muted;
    localStorage.setItem('snowman-muted', muted ? '1' : '0');
    $('#btnSound').textContent = muted ? '🔇' : '🔊';
    if (!muted) tone(880, 0.2);
  });
  $('#btnSound').textContent = muted ? '🔇' : '🔊';

  let toastTimer = 0;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // ---------------- ループ ----------------
  function resize() {
    DPR = Math.min(devicePixelRatio || 1, 2);
    const oldMax = W ? maxR() : 0;
    W = innerWidth;
    H = innerHeight;
    cv.width = W * DPR;
    cv.height = H * DPR;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    makeGround();
    if (phase === 'body' || phase === 'head') {
      const keep = ball && oldMax ? ball.r / oldMax : 0.1;
      resetField();
      if (ball) {
        ball.r = keep * maxR();
        ball.x = clamp(ball.x, ball.r, W - ball.r);
        ball.y = clamp(ball.y, ball.r, H - ball.r);
      }
    }
  }
  for (let i = 0; i < 70; i++) flakes.push({ x: Math.random(), y: Math.random(), v: rand(0.0006, 0.0016), s: rand(1, 2.6) });

  function frame() {
    t++;
    if (phase === 'body' || phase === 'head') {
      stepRoll();
      drawRoll();
    } else {
      stepBuild();
      drawBuild();
    }
    requestAnimationFrame(frame);
  }

  addEventListener('resize', resize);
  resize();
  startRoll('body');
  requestAnimationFrame(frame);

  // tools/og.html（プレビュー画像づくり）から絵だけ借りるための入口
  window.snowmanArt = { drawScene, drawSnowman, look };
})();
