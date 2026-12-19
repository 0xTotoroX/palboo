/* [INPUT]: 菜单可见空间、当前模型可用档位和速度、视口指针坐标。
 * [OUTPUT]: 固定思考拨盘与按需展开的速度弧线，预览不写入宿主。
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

export function createMenuArc(host, levels, { left, width: w, extension }) {
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  shadow.adoptedStyleSheets = [sheet];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  host.style.removeProperty('--pull-width');
  host.removeAttribute('data-speed-rails');
  const h = host.clientHeight - parseFloat(getComputedStyle(host).paddingTop) - 32;
  const margin = clamp(h / (2 * levels.length), 13, 31);
  const span = h - 2 * margin;
  const pitch = span / Math.max(1, levels.length - 1);
  const yAt = (i) => (levels.length === 1 ? h / 2 : margin + i * pitch);
  const mirror = (x) => (left ? w - x : x);
  const slot = extension / 2;
  function railAt(base, bow, tickScale = 1) {
    const at = (y) => base + bow * (1 - ((y - h / 2) / (span / 2)) ** 2);
    const d =
      'M' +
      base +
      ' ' +
      margin +
      ' Q' +
      (base + 2 * bow) +
      ' ' +
      h / 2 +
      ' ' +
      base +
      ' ' +
      (h - margin);
    let marks = '';
    const lines = [];
    for (let i = 0; i <= (levels.length - 1) * 6; i++) {
      const y = yAt(i / 6);
      const angle = Math.atan((8 * bow * (y - h / 2)) / (span * span));
      const u = Math.cos(angle),
        v = Math.sin(angle);
      const length = (i % 6 === 0 ? 9 : i % 3 === 0 ? 6 : 3) * tickScale;
      const start = at(y) + 7 * tickScale * u,
        top = y + 7 * tickScale * v;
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
    const html =
      '<g class="track"><path class="rail" d="' +
      d +
      '"/><path class="ticks" d="' +
      marks +
      '"/><path class="trail" pathLength="1" d="' +
      d +
      '"/><path class="hot"/></g>';
    return { at, lines, html };
  }
  const rails = [
    railAt(w * 0.54, w * 0.16),
    ...[0, 1].map((i) => railAt(w + i * slot + slot * 0.3, slot * 0.2, Math.min(1, slot / 38))),
  ];
  shadow.innerHTML =
    '<section role="slider" tabindex="0" aria-label="Reasoning" aria-orientation="vertical" aria-valuemin="1" aria-valuemax="' +
    levels.length +
    '">' +
    '<svg aria-hidden="true"><g transform="' +
    (left ? 'translate(' + w + ' 0) scale(-1 1)' : '') +
    '">' +
    rails.map((r) => r.html).join('') +
    '<g class="thumb"><circle r="10.5"/><g class="eyes" stroke="none"><rect x="-4.7" y="-4" width="3.1" height="8" rx="1.55"/><rect x="1.6" y="-4" width="3.1" height="8" rx="1.55"/></g></g></g></svg>' +
    levels
      .map(
        (key, i) =>
          '<span class="level" style="top:' +
          yAt(i) +
          'px;left:' +
          mirror(rails[0].at(yAt(i)) - 44) +
          'px">' +
          mark(key) +
          '</span>',
      )
      .join('') +
    '<div class="pull" hidden aria-hidden="true"></div></section><output aria-live="off"><strong></strong><span></span></output>';
  const $ = (s) => shadow.querySelector(s);
  const board = $('section'),
    thumb = $('.thumb'),
    labels = [...shadow.querySelectorAll('.level')];
  const tracks = [...shadow.querySelectorAll('.track')].map((el, i) => ({
    ...rails[i],
    el,
    trail: el.querySelector('.trail'),
    hot: el.querySelector('.hot'),
  }));
  const pull = $('.pull');
  let model, speeds, grade, lane, selected;
  let exposed = 0,
    oldExposed = 0;
  function collapse() {
    if (!exposed) return;
    exposed = 0;
    host.style.removeProperty('--pull-width');
    host.removeAttribute('data-speed-rails');
    pull.hidden = true;
  }
  function expand(speed, count) {
    if (count !== exposed) {
      exposed = count;
      host.dataset.speedRails = String(count);
      host.style.setProperty('--pull-width', count * slot + 'px');
      pull.innerHTML = speeds
        .slice(1, count + 1)
        .map((tier) => '<span class="stop">' + speedMark(tier) + '</span>')
        .join('');
      pull.style.width = count * slot + 'px';
      pull.hidden = false;
    }
    for (let i = 0; i < count; i++) {
      pull.children[i].classList.toggle('active', i + 1 === speed);
    }
  }
  function preview(index, speed, y = yAt(index), x) {
    const ok = model.allowed.includes(levels[index]);
    const q = levels.length === 1 ? 0 : (y - margin) / pitch;
    const track = tracks[Math.min(exposed, speed)];
    thumb.setAttribute('transform', 'translate(' + (x ?? track.at(y)) + ' ' + y + ')');
    for (const item of tracks) item.el.classList.toggle('active', ok && item === track);
    if (index !== grade || speed !== lane || exposed !== oldExposed) {
      oldExposed = exposed;
      grade = index;
      lane = speed;
      host.toggleAttribute('data-unavailable', !ok);
      selected = ok ? { model: model.id, reasoning: levels[index], speed: speeds[speed] } : null;
      labels.forEach((el, i) => el.classList.toggle('active', i === index));
      const name = effort(levels[index]),
        tier = speedNames[speeds[speed]];
      $('output span').innerHTML =
        '· ' +
        (ok ? mark(levels[index]) : 'Unavailable') +
        (ok && !exposed && speed ? ' ' + speedMark(speeds[speed]) : '');
      board.setAttribute('aria-valuenow', index + 1);
      board.setAttribute(
        'aria-valuetext',
        [model.label, name, tier, ok ? '' : 'Unavailable'].join(' ').trim(),
      );
    }
    track.trail.style.strokeDasharray = clamp((y - margin) / span, 0.0001, 1) + ' 1.1';
    if (!reduced.matches) {
      labels.forEach((el, i) =>
        el.style.setProperty('--size', (1 + 0.2 * smooth(1 - Math.abs(i - q))).toFixed(3)),
      );
      let path = '';
      track.lines.forEach(({ line, u, v }, i) => {
        const distance = q - i / 6,
          amount = 4 * smooth(1 - Math.abs(distance) * 2);
        if (i <= q * 6 || amount)
          path += line + 'l' + (u * amount).toFixed(1) + ' ' + (v * amount).toFixed(1);
      });
      track.hot.setAttribute('d', path);
    }
    return selected;
  }
  function show(next, current) {
    model = next;
    speeds = model.speeds;
    collapse();
    grade = -1;
    $('output strong').textContent = model.label;
    labels.forEach((el, i) => el.classList.toggle('off', !model.allowed.includes(levels[i])));
    const initial =
      (model.id === current?.model && levels.includes(current.reasoning)) ||
      model.allowed.includes(current?.reasoning)
        ? current.reasoning
        : model.allowed[0];
    preview(levels.indexOf(initial), Math.max(0, speeds.indexOf(current?.speed)));
  }
  function startDrag(start) {
    const rect = board.getBoundingClientRect();
    const ball = thumb.getBoundingClientRect();
    const initialGrade = grade;
    const grabbed =
      start.composedPath().includes(board) &&
      start.clientX >= ball.left &&
      start.clientX <= ball.right &&
      start.clientY >= ball.top &&
      start.clientY <= ball.bottom;
    const startSpeed = lane;
    const last = speeds.length - 1;
    // 仅按下时读取布局。球沿弧线跟随纵向位移，横向拖动只改变速度。
    return ({ clientX, clientY }) => {
      if (!rect.width || !rect.height) return null;
      if (clientY < rect.top || clientY > rect.bottom) {
        collapse();
        return null;
      }
      const x = ((clientX - rect.left) / rect.width) * w;
      const y = grabbed
        ? yAt(initialGrade) + ((clientY - start.clientY) * h) / rect.height
        : ((clientY - rect.top) * h) / rect.height;
      const py = clamp(y, margin, h - margin);
      // 横向只控制菜单外侧的速度选区。边界相对按下时的固定拨盘计算，
      // 不随鼠标高度、菜单展开宽度或当前模型的可选档数漂移。
      const distance = ((left ? -1 : 1) * (clientX - start.clientX) * w) / rect.width;
      const outward = mirror(x);
      const beyond = outward - w;
      const pulling = grabbed ? distance > 6 : beyond > -slot;
      let speed = startSpeed;
      if (last && pulling && beyond >= 0) {
        speed = Math.min(last, 1 + Math.floor(beyond / slot));
      } else if (grabbed && distance < 0) {
        speed = Math.max(0, startSpeed + Math.round(distance / slot));
      }
      if (last && pulling) {
        const visibleRails = Math.min(last, beyond > slot * 0.45 ? 2 : 1);
        expand(speed, visibleRails);
      } else collapse();
      const index = levels.length === 1 ? 0 : Math.round((py - margin) / pitch);
      // 横拖时滑块连续跟随指针，移动范围由已露出的最外侧弧线限定。
      const thumbX = exposed ? clamp(outward, tracks[0].at(py), tracks[exposed].at(py)) : undefined;
      const choice = preview(index, speed, py, thumbX);
      if (outward < 0) return null;
      if (grabbed && last) return choice;
      return beyond <= last * slot ? choice : null;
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
  return { board, show, startDrag, move, collapse, selection: () => selected };
}
