/* [INPUT]: 菜单可见空间、当前模型可用档位和速度、视口指针坐标。
 * [OUTPUT]: 等距同弧度的思考与速度轨道、拖动吸附、向模型列表回拉降速和释放判定，预览不写入宿主。
 * [POS]: 仅开发版的原生菜单视图。 [PROTOCOL]: 见 ui/codex/AGENTS.md。 */
import { iconSvg } from '../shared/icons/index.js';
import { modelSpeeds } from '../features/model/catalog';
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

export function createMenuArc(host, allLevels, { left, width: w, extension }) {
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  shadow.adoptedStyleSheets = [sheet];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  host.style.removeProperty('--pull-width');
  host.removeAttribute('data-speed-rails');
  const h = host.clientHeight - parseFloat(getComputedStyle(host).paddingTop) - 32;
  // 每屏最多八档。扩展档位随滚轮或方向键移动，持续档始终在末尾。
  const count = Math.min(8, Math.max(3, Math.floor(h / 22)), allLevels.length);
  const persistent = allLevels.at(-1) === 'persistent';
  const capacity = count - Number(persistent);
  const normalCount = allLevels.length - Number(persistent);
  let offset = 0;
  const levels = allLevels.slice(0, count);
  if (persistent) levels[count - 1] = 'persistent';
  const margin = clamp(h / (2 * levels.length), 13, 31);
  const span = h - 2 * margin;
  const pitch = span / Math.max(1, levels.length - 1);
  const yAt = (i) => (levels.length === 1 ? h / 2 : margin + i * pitch);
  const mirror = (x) => (left ? w - x : x);
  // 同一条贝塞尔曲线平移两次。最外侧预留刻度与小球的绘制空间。
  const base = w * 0.54;
  const bow = w * 0.16;
  const spacing = (w + extension - 24 - base - bow) / 2;
  const curveX = (y) => base + bow * (1 - ((y - h / 2) / (span / 2)) ** 2);
  const d = `M${base} ${margin}Q${base + 2 * bow} ${h / 2} ${base} ${h - margin}`;
  const ticks = [];
  for (let i = 0; i <= (levels.length - 1) * 6; i++) {
    const y = yAt(i / 6);
    const angle = Math.atan((8 * bow * (y - h / 2)) / (span * span));
    const u = Math.cos(angle),
      v = Math.sin(angle);
    const length = i % 6 === 0 ? 9 : i % 3 === 0 ? 6 : 3;
    const line = `M${(curveX(y) + 7 * u).toFixed(1)} ${(y + 7 * v).toFixed(1)}l${(length * u).toFixed(1)} ${(length * v).toFixed(1)}`;
    ticks.push({ line, u, v });
  }
  const marks = ticks.map((t) => t.line).join('');
  const rails = [0, 1, 2].map(
    (i) => `<g class="track" transform="translate(${i * spacing} 0)">
    <path class="rail" d="${d}"/><path class="ticks" d="${marks}"/>
    <path class="trail" pathLength="1" d="${d}"/><path class="hot"/></g>`,
  );
  shadow.innerHTML =
    '<section role="slider" tabindex="0" aria-label="Reasoning" aria-orientation="vertical" aria-valuemin="1" aria-valuemax="' +
    allLevels.length +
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
          mirror(curveX(yAt(i)) - 44) +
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
  const tracks = [...shadow.querySelectorAll('.track')].map((el) => ({
    el,
    trail: el.querySelector('.trail'),
    hot: el.querySelector('.hot'),
  }));
  const pull = $('.pull');
  let model, speeds, grade, lane, selected, enabled;
  let exposed = 0;
  let activeRail = 0;
  let oldExposed = 0,
    oldRail = 0;
  let settleFrame = 0;
  // 从模型行起拖时按整条弧线的横向中心划分速度。
  const center = base + bow / 2;
  const separation = Math.min(4, spacing * 0.1);
  function snapLane(offset, previous) {
    const crossing = offset - previous * spacing;
    if (Math.abs(crossing) <= spacing / 2 + separation) return previous;
    return clamp(Math.round(offset / spacing), 0, speeds.length - 1);
  }
  function snapGrade(y, previous) {
    // 只对可用档位求最近点。两档中间优先保留上次选中项，避免轻微偏移来回跳。
    let nearest = previous;
    let distance = model.allowed.includes(levels[previous])
      ? Math.abs(y - yAt(previous)) - Math.min(5, pitch * 0.16)
      : Infinity;
    for (const index of enabled) {
      const next = Math.abs(y - yAt(index));
      if (next < distance) {
        nearest = index;
        distance = next;
      }
    }
    return nearest;
  }
  function collapse() {
    cancelAnimationFrame(settleFrame);
    settleFrame = 0;
    hideSpeeds();
  }
  function hideSpeeds() {
    activeRail = 0;
    if (!exposed) return;
    exposed = 0;
    host.style.removeProperty('--pull-width');
    host.removeAttribute('data-speed-rails');
    pull.hidden = true;
  }
  function expand(speed, count) {
    activeRail = speed;
    if (count !== exposed) {
      exposed = count;
      host.dataset.speedRails = String(count);
      host.style.setProperty('--pull-width', (count * extension) / 2 + 'px');
      pull.innerHTML = speeds
        .slice(1, count + 1)
        .map((tier, i) => {
          const x = mirror(base + (i + 1) * spacing);
          return '<span class="stop" style="left:' + x + 'px">' + speedMark(tier) + '</span>';
        })
        .join('');
      pull.hidden = false;
    }
    for (let i = 0; i < count; i++) {
      pull.children[i].classList.toggle('active', i + 1 === speed);
    }
  }
  function preview(index, speed, y = yAt(index)) {
    const ok = model.allowed.includes(levels[index]);
    const q = levels.length === 1 ? 0 : (y - margin) / pitch;
    const track = tracks[activeRail];
    thumb.setAttribute('transform', `translate(${curveX(y)} ${y})`);
    thumb.style.translate = `${activeRail * spacing}px 0`;
    for (const item of tracks) item.el.classList.toggle('active', ok && item === track);
    if (index !== grade || speed !== lane || exposed !== oldExposed || oldRail !== activeRail) {
      oldRail = activeRail;
      oldExposed = exposed;
      grade = index;
      lane = speed;
      host.toggleAttribute('data-unavailable', !ok);
      selected =
        ok && model.speeds.includes(speeds[speed])
          ? { model: model.id, reasoning: levels[index], speed: speeds[speed] }
          : null;
      labels.forEach((el, i) => el.classList.toggle('active', i === index));
      const name = effort(levels[index]),
        tier = speedNames[speeds[speed]];
      $('output span').innerHTML =
        '· ' +
        (ok ? mark(levels[index]) : 'Unavailable') +
        (ok && !activeRail && speed ? ' ' + speedMark(speeds[speed]) : '');
      board.setAttribute('aria-valuenow', allLevels.indexOf(levels[index]) + 1);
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
      ticks.forEach(({ line, u, v }, i) => {
        const distance = q - i / 6,
          amount = 4 * smooth(1 - Math.abs(distance) * 2);
        if (i <= q * 6 || amount)
          path += line + 'l' + (u * amount).toFixed(1) + ' ' + (v * amount).toFixed(1);
      });
      track.hot.setAttribute('d', path);
    }
    return selected;
  }
  function reveal(index) {
    const next =
      index >= normalCount ? normalCount - capacity : clamp(offset, index - capacity + 1, index);
    if (next !== offset) {
      offset = next;
      for (let i = 0; i < capacity; i++) {
        levels[i] = allLevels[offset + i];
        labels[i].innerHTML = mark(levels[i]);
      }
      grade = -1;
    }
    enabled = levels.map((_, i) => i).filter((i) => model.allowed.includes(levels[i]));
    labels.forEach((el, i) => el.classList.toggle('off', !model.allowed.includes(levels[i])));
    return levels.indexOf(allLevels[index]);
  }
  function show(next, current) {
    model = next;
    // 保留只能显示的当前速度，不能因该档已锁定而把实际速度降成 Standard。
    speeds =
      model.id === current?.model && !model.speeds.includes(current.speed)
        ? modelSpeeds.filter((speed) => model.speeds.includes(speed) || speed === current.speed)
        : model.speeds;
    collapse();
    grade = -1;
    $('output strong').textContent = model.label;
    const initial = allLevels.includes(current?.reasoning)
      ? current.reasoning
      : allLevels.find((level) => model.allowed.includes(level));
    preview(reveal(allLevels.indexOf(initial)), Math.max(0, speeds.indexOf(current?.speed)));
  }
  function startDrag(start) {
    const rect = board.getBoundingClientRect();
    const ball = thumb.getBoundingClientRect();
    const initialGrade = grade;
    const onBoard = start.composedPath().includes(board);
    const radius = (16 * rect.width) / w;
    const grabbed =
      onBoard &&
      Math.abs(start.clientX - ball.left - ball.width / 2) <= radius &&
      Math.abs(start.clientY - ball.top - ball.height / 2) <=
        Math.min(radius, (pitch * rect.height) / h / 2);
    const startSpeed = lane;
    const startY = grabbed
      ? yAt(initialGrade)
      : clamp(((start.clientY - rect.top) * h) / rect.height, margin, h - margin);
    const startX = curveX(startY);
    // 已加速时主弧仍在原位。从球心回拉约一个球的距离即可降一档。
    const inward = onBoard && startSpeed > 0 ? host.parentElement.getBoundingClientRect() : null;
    const firstStep = Math.min(16, spacing / 3);
    let stepsBack = 0;
    const last = speeds.length - 1;
    const initialAllowed = enabled.includes(initialGrade);
    let renderedY = yAt(grade);
    let previousY = renderedY;
    let lastMove = 0,
      lastFrame = 0,
      velocity = 0;
    // 同一手势只有一个纵向跟随动画。吸附目标由当前可用档决定，横拖不会重启它。
    function settle(now) {
      settleFrame = 0;
      if (!host.isConnected) return;
      const target = yAt(grade);
      const delta = previousY - target;
      // 在连续可选档间保留跟手感，停下来时收回偏移。灰色档没有吸引力。
      const adjacent = enabled.includes(grade + Math.sign(delta));
      const bias = adjacent
        ? delta *
          smooth((Math.abs(delta) / pitch - 0.1) / 0.44) *
          (1 - smooth((now - lastMove - 20) / 50))
        : 0;
      const goal = target + bias;
      const dt = clamp(now - lastFrame, 0, 40) / 1000;
      lastFrame = now;
      // 临界阻尼的解析解，按经过时间追随目标，快速反向时继承速度。
      const frequency = 48;
      const offset = renderedY - goal;
      const change = velocity + frequency * offset;
      const decay = Math.exp(-frequency * dt);
      renderedY = goal + (offset + change * dt) * decay;
      velocity = (velocity - frequency * change * dt) * decay;
      if (Math.abs(renderedY - target) < 0.15 && Math.abs(velocity) < 8 && !bias) {
        velocity = 0;
        renderedY = target;
      } else settleFrame = requestAnimationFrame(settle);
      preview(grade, lane, renderedY);
    }
    function follow(index, speed, y) {
      if (reduced.matches) return preview(index, speed);
      if (Math.abs(previousY - y) > 0.5 || index !== grade) {
        previousY = y;
        lastMove = performance.now();
        if (!settleFrame) {
          lastFrame = lastMove;
          settleFrame = requestAnimationFrame(settle);
        }
      }
      if (index === grade && speed === lane && oldExposed === exposed && oldRail === activeRail)
        return selected;
      return preview(index, speed, renderedY);
    }
    // 仅按下时读取布局。球沿弧线跟随纵向位移，横向拖动只改变速度。
    return ({ clientX, clientY }) => {
      if (!rect.width || !rect.height) return null;
      const x = ((clientX - rect.left) / rect.width) * w;
      const outward = mirror(x);
      const overList =
        inward &&
        clientX >= inward.left &&
        clientX <= inward.right &&
        clientY >= inward.top &&
        clientY <= inward.bottom;
      // 回拉越过主弧后以整张列表为落点，越界时撤销预览和未完成的吸附。
      if (
        !overList &&
        (outward < 0 ||
          clientY < rect.top ||
          clientY > rect.bottom ||
          (!grabbed && outward > w + (last * extension) / 2))
      ) {
        collapse();
        stepsBack = 0;
        velocity = 0;
        renderedY = previousY = yAt(initialGrade);
        preview(initialGrade, startSpeed);
        return null;
      }
      const y = grabbed
        ? yAt(initialGrade) + ((clientY - start.clientY) * h) / rect.height
        : ((clientY - rect.top) * h) / rect.height;
      const py = overList ? yAt(initialGrade) : clamp(y, margin, h - margin);
      const distance = ((left ? -1 : 1) * (clientX - start.clientX) * w) / rect.width;
      if (grabbed && !initialAllowed && Math.abs(py - yAt(initialGrade)) < pitch / 2) return null;
      // 从按下点竖直拖和顺着主弧拖都只调思考档。超出两条路径的部分才算横拖。
      const bend = overList ? 0 : curveX(py) - startX;
      const sideways = distance - clamp(distance, Math.min(0, bend), Math.max(0, bend));
      // 抓球时以实际按下点为准，分界取直拖和沿弧拖的中点，避免球边缘偏移一档。
      const travel = grabbed ? distance - bend / 2 : outward - center;
      const pulling =
        last > 0 &&
        (grabbed
          ? sideways > (exposed ? 3 : 6)
          : (!onBoard || sideways >= firstStep) && travel > spacing * 0.15);
      let speed = startSpeed;
      if (pulling) {
        stepsBack = 0;
        const nextRail = snapLane(travel, activeRail);
        // 从已加速的主弧起手，在真正进入外轨前保留原配置，避免轻微横移就跳档。
        speed = nextRail === 0 ? startSpeed : nextRail;
        const showUltra =
          last === 2 && (nextRail === 2 || travel > spacing * (exposed === 2 ? 1.12 : 1.34));
        expand(nextRail, showUltra ? 2 : 1);
      } else {
        hideSpeeds();
        if (inward) {
          // 以竖向为主的斜拖允许落在刻度内侧。拉进列表仍按完整的回拉距离降速。
          const vertical = Math.abs(py - startY) > 2 * Math.abs(distance);
          const back = vertical && !overList ? 0 : -sideways;
          while (stepsBack < startSpeed && back >= firstStep + stepsBack * spacing) stepsBack++;
          while (stepsBack && back < firstStep + (stepsBack - 1) * spacing - separation)
            stepsBack--;
          speed = startSpeed - stepsBack;
        }
      }
      const index =
        grabbed || pulling
          ? snapGrade(py, grade)
          : clamp(Math.round((py - margin) / pitch), 0, levels.length - 1);
      return follow(index, speed, py);
    };
  }
  function move(delta, horizontal = false) {
    if (horizontal)
      return preview(grade, clamp(lane + delta * (left ? -1 : 1), 0, speeds.length - 1));
    if (!delta) return;
    let next = allLevels.indexOf(levels[grade]) + delta;
    while (next >= 0 && next < allLevels.length) {
      if (model.allowed.includes(allLevels[next])) return preview(reveal(next), lane);
      next += delta;
    }
  }
  return { board, show, startDrag, move, collapse, selection: () => selected };
}
