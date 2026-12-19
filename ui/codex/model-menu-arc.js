/* [INPUT]: 菜单可见空间、当前模型可用档位和速度、视口指针坐标。
 * [OUTPUT]: 哑光弧形拨盘、按下时捕获的拖动坐标与一次候选选择，预览不写入宿主。
 * [POS]: 仅开发版的原生菜单视图。 [PROTOCOL]: 见 ui/codex/AGENTS.md。 */
import { iconSvg } from '../shared/icons/index.js';
import { clamp, escapeHtml } from '../shared/text.js';
import css from './model-menu-arc.css';

const speedNames = { standard: 'Standard', fast: 'Fast', ultrafast: 'Ultra Fast' };
function effort(key) {
  return key === 'xhigh' ? 'Xhigh' : key[0].toUpperCase() + key.slice(1);
}
function speedMark(tier) {
  if (tier === 'standard') return speedNames.standard;
  const bolt = iconSvg('bolt-filled');
  const glyph = tier === 'fast' ? bolt : bolt + bolt;
  return (
    '<span class="speed-glyph" role="img" aria-label="' +
    speedNames[tier] +
    '" title="' +
    speedNames[tier] +
    '">' +
    glyph +
    '</span>'
  );
}
function mark(key) {
  return key === 'persistent' ? iconSvg('model-persistent') : escapeHtml(effort(key));
}
function smooth(value) {
  const s = clamp(value, 0, 1);
  return s * s * (3 - 2 * s);
}

export function createMenuArc(host, levels, left) {
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  shadow.adoptedStyleSheets = [sheet];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const w = host.clientWidth,
    h = host.clientHeight - 64;
  const margin = clamp(h / (2 * levels.length), 13, 31),
    span = h - 2 * margin;
  const pitch = span / Math.max(1, levels.length - 1);
  const yAt = (i) => (levels.length === 1 ? h / 2 : margin + i * pitch);
  const mirror = (x) => (left ? w - x : x);
  const bow = clamp(w * 0.088, 14, 25);
  const base = clamp(w * 0.36, 72, 98);
  const step = (w - base - bow - 22) / 2;
  const at = (lane, y) => base + lane * step + bow * (1 - ((y - h / 2) / (span / 2)) ** 2);
  const rails = [],
    ticks = [];
  for (let lane = 0; lane < 3; lane++) {
    const x = base + lane * step;
    const d =
      'M' + x + ' ' + margin + ' Q' + (x + 2 * bow) + ' ' + h / 2 + ' ' + x + ' ' + (h - margin);
    let marks = '';
    const lines = [];
    for (let i = 0; i <= (levels.length - 1) * 6; i++) {
      const y = yAt(i / 6),
        a = Math.atan((8 * bow * (y - h / 2)) / (span * span));
      const u = Math.cos(a),
        v = Math.sin(a),
        length = i % 6 === 0 ? 10 : i % 3 === 0 ? 6 : 3;
      const start = at(lane, y) + 8 * u,
        top = y + 8 * v;
      const line =
        'M' +
        start.toFixed(1) +
        ' ' +
        top.toFixed(1) +
        'l' +
        (length * u).toFixed(1) +
        ' ' +
        (length * v).toFixed(1);
      lines.push({ line, u, v });
      marks += line;
    }
    ticks.push(lines);
    rails.push(
      '<g class="track"><path class="rail" d="' +
        d +
        '"/><path class="ticks" d="' +
        marks +
        '"/><path class="trail" pathLength="1" d="' +
        d +
        '"/><path class="hot"/></g>',
    );
  }
  const label = 'Reasoning';
  shadow.innerHTML =
    '<header><b>' +
    label +
    '</b></header><section role="slider" tabindex="0" aria-label="' +
    label +
    '" aria-orientation="vertical" aria-valuemin="1" aria-valuemax="' +
    levels.length +
    '">' +
    '<svg aria-hidden="true"><g transform="' +
    (left ? 'translate(' + w + ' 0) scale(-1 1)' : '') +
    '">' +
    rails.join('') +
    '<g class="thumb"><circle r="10.5"/><g class="eyes" stroke="none"><rect x="-4.7" y="-4" width="3.1" height="8" rx="1.55"/><rect x="1.6" y="-4" width="3.1" height="8" rx="1.55"/></g></g></g></svg>' +
    levels
      .map(
        (key, i) =>
          '<span class="level" style="top:' +
          yAt(i) +
          'px;left:' +
          mirror(at(0, yAt(i)) - 44) +
          'px">' +
          mark(key) +
          '</span>',
      )
      .join('') +
    '</section><output aria-live="off"><strong></strong><span></span></output>';
  const $ = (s) => shadow.querySelector(s);
  const board = $('section'),
    thumb = $('.thumb'),
    labels = [...shadow.querySelectorAll('.level')];
  const tracks = [...shadow.querySelectorAll('.track')].map((el) => ({
    el,
    trail: el.querySelector('.trail'),
    hot: el.querySelector('.hot'),
  }));
  let model, speeds, grade, lane, selected, heads, inset;
  function preview(index, speed, y = yAt(index), depth = speed) {
    const ok = model.allowed.includes(levels[index]);
    const q = levels.length === 1 ? 0 : (y - margin) / pitch;
    const active = tracks[speed];
    thumb.setAttribute('transform', 'translate(' + at(depth, y) + ' ' + y + ')');
    for (const [i, { el }] of tracks.entries()) {
      const a = i < speeds.length ? smooth((depth - i + 0.94) / 0.72) : 0;
      el.style.opacity = String(a);
      el.style.translate = (reduced.matches ? 0 : (a - 1) * step * 0.36) + 'px 0';
      if (heads[i]) heads[i].style.opacity = String(0.48 + 0.52 * a);
    }
    if (index !== grade || speed !== lane) {
      grade = index;
      lane = speed;
      host.toggleAttribute('data-unavailable', !ok);
      selected = ok ? { model: model.id, reasoning: levels[index], speed: speeds[speed] } : null;
      labels.forEach((el, i) => el.classList.toggle('active', i === index));
      tracks.forEach(({ el }, i) => el.classList.toggle('active', ok && speed === i));
      heads.forEach((el, i) => el.classList.toggle('active', i === speed));
      const name = effort(levels[index]),
        tier = speedNames[speeds[speed]];
      $('output span').innerHTML =
        '· ' + mark(levels[index]) + ' · ' + (ok ? speedMark(speeds[speed]) : 'Unavailable');
      board.setAttribute('aria-valuenow', index + 1);
      board.setAttribute(
        'aria-valuetext',
        [model.label, name, tier, ok ? '' : 'Unavailable'].join(' ').trim(),
      );
    }
    active.trail.style.strokeDasharray = clamp((y - margin) / span, 0.0001, 1) + ' 1.1';
    if (!reduced.matches) {
      labels.forEach((el, i) =>
        el.style.setProperty('--size', (1 + 0.2 * smooth(1 - Math.abs(i - q))).toFixed(3)),
      );
      let path = '';
      ticks[speed].forEach(({ line, u, v }, i) => {
        const distance = q - i / 6,
          amount = 4 * smooth(1 - Math.abs(distance) * 2);
        if (i <= q * 6 || amount)
          path += line + 'l' + (u * amount).toFixed(1) + ' ' + (v * amount).toFixed(1);
      });
      active.hot.setAttribute('d', path);
    }
    return selected;
  }
  function show(next, current) {
    model = next;
    speeds = model.speeds;
    // 单速和双速模型收回空轨道的留白，命中区与视图共用同一偏移。
    inset = ((3 - speeds.length) * step) / 2;
    const shift = (left ? -inset : inset) + 'px 0';
    board.querySelector('svg').style.translate = shift;
    for (const el of labels) el.style.translate = shift;
    $('header').style.flexDirection = left ? 'row-reverse' : 'row';
    grade = -1;
    $('output strong').textContent = model.label;
    $('header').innerHTML =
      (speeds.length === 1 ? '<b>' + label + '</b>' : '') +
      speeds
        .map(
          (tier) =>
            '<span class="speed-label" data-speed="' + tier + '">' + speedMark(tier) + '</span>',
        )
        .join('');
    heads = [...shadow.querySelectorAll('.speed-label')];
    labels.forEach((el, i) => el.classList.toggle('off', !model.allowed.includes(levels[i])));
    const initial =
      (model.id === current?.model && levels.includes(current.reasoning)) ||
      model.allowed.includes(current?.reasoning)
        ? current.reasoning
        : model.allowed[0];
    preview(levels.indexOf(initial), Math.max(0, speeds.indexOf(current?.speed)));
  }
  // 从名单或空白区滑入时按轨道位置选速。横向分界不随弧线弯曲。
  function laneAt(x) {
    const raw = (mirror(x) - inset - base - bow / 2) / step;
    const band = Math.floor(raw);
    const pad = (bow / 2 + 1) / step;
    return band + smooth((raw - band - pad) / (1 - 2 * pad));
  }

  function startDrag(start) {
    const rect = board.getBoundingClientRect();
    const ball = thumb.getBoundingClientRect();
    const targets = heads.map((head) => head.getBoundingClientRect());
    const initialGrade = grade,
      initialLane = lane;
    const grabbed =
      start.composedPath().includes(board) &&
      start.clientX >= ball.left &&
      start.clientX <= ball.right &&
      start.clientY >= ball.top &&
      start.clientY <= ball.bottom;
    // 仅按下时读取布局。球跟随相对位移，抓在球边也不会跳档。
    return ({ clientX, clientY }) => {
      if (!rect.width || !rect.height) return null;
      if (clientY < rect.top) {
        const target = targets.findIndex(
          (box) =>
            clientX >= box.left &&
            clientX <= box.right &&
            clientY >= box.top &&
            clientY <= box.bottom,
        );
        return target < 0 ? null : preview(initialGrade, target);
      }
      if (clientY > rect.bottom) return null;
      const x = ((clientX - rect.left) / rect.width) * w;
      const y = grabbed
        ? yAt(initialGrade) + ((clientY - start.clientY) * h) / rect.height
        : ((clientY - rect.top) * h) / rect.height;
      const py = clamp(y, margin, h - margin);
      const position = grabbed
        ? initialLane + ((left ? -1 : 1) * (clientX - start.clientX) * w) / (rect.width * step)
        : laneAt(x);
      const depth = clamp(position, 0, speeds.length - 1);
      const index = levels.length === 1 ? 0 : Math.round((py - margin) / pitch);
      const choice = preview(index, Math.round(depth), py, depth);
      // 拉住球越过外侧边缘，仍提交已经亮起的最外档。往名单方向退回可取消。
      if (grabbed && speeds.length > 1 && mirror(x) > w) return choice;
      return clientX >= rect.left && clientX <= rect.right ? choice : null;
    };
  }
  function move(delta, horizontal = false) {
    if (horizontal)
      return preview(grade, clamp(lane + delta * (left ? -1 : 1), 0, speeds.length - 1));
    const enabled = levels
      .map((level, i) => (model.allowed.includes(level) ? i : -1))
      .filter((i) => i >= 0);
    const next = delta > 0 ? enabled.find((i) => i > grade) : enabled.findLast((i) => i < grade);
    preview(next ?? grade, lane);
  }
  return { board, show, startDrag, move, selection: () => selected };
}
