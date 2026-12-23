/* [INPUT]: 菜单可见空间、模型行位置、当前模型可用档位和速度、视口指针坐标。
 * [OUTPUT]: 模型行到档位的引导线、跟随小球的刻度和速度弧线，预览不写入宿主。
 * [POS]: 原生模型菜单弧形拨盘视图。 [PROTOCOL]: 见 ui/codex/AGENTS.md。 */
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
  sheet.replaceSync(String(css));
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
  const labelX = (y) => curveX(y) - 44;
  const d = `M${base} ${margin}Q${base + 2 * bow} ${h / 2} ${base} ${h - margin}`;
  const ticks = [];
  const divisions = clamp(Math.round(pitch / 10) * 2, 4, 12);
  for (let i = 0; i <= (levels.length - 1) * divisions; i++) {
    const y = yAt(i / divisions);
    const angle = Math.atan((8 * bow * (y - h / 2)) / (span * span));
    const u = Math.cos(angle),
      v = Math.sin(angle);
    const major = i % divisions === 0;
    const length = major ? 9 : i % (divisions / 2) === 0 ? 6 : 3;
    const line = `M${(curveX(y) + 7 * u).toFixed(1)} ${(y + 7 * v).toFixed(1)}l${(length * u).toFixed(1)} ${(length * v).toFixed(1)}`;
    ticks.push({ line, u, v, lift: major ? 7 : 5 });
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
    '<g class="guide"><path/><circle cx="4" r="2.2"/></g>' +
    '<g class="thumb"><circle r="10.5"/><g class="eyes" stroke="none"><rect x="-4.7" y="-4" width="3.1" height="8" rx="1.55"/><rect x="1.6" y="-4" width="3.1" height="8" rx="1.55"/></g></g></g></svg>' +
    levels
      .map(
        (key, i) =>
          '<span class="level" style="top:' +
          yAt(i) +
          'px;left:' +
          mirror(labelX(yAt(i))) +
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
  const guide = $('.guide path'),
    pin = $('.guide circle');
  let rowY = null,
    focusY;
  function drawGuide(y) {
    focusY = y;
    if (rowY === null) return;
    // 终点留在文字前，不穿过文字或内侧速度弧。整个 SVG 共用镜像坐标。
    const end = Math.max(7, labelX(y) - 28);
    const reach = (end - 4) * 0.62;
    guide.setAttribute('d', `M4 ${rowY} C${4 + reach} ${rowY} ${end - reach} ${y} ${end} ${y}`);
  }
  function anchor(row, menu) {
    const source = row.getBoundingClientRect();
    const viewport = menu.getBoundingClientRect();
    const area = board.getBoundingClientRect();
    const mid = source.top + source.height / 2;
    if (!area.height || !source.height || mid < viewport.top || mid > viewport.bottom) {
      rowY = null;
      guide.removeAttribute('d');
      return;
    }
    rowY = ((mid - area.top) * h) / area.height;
    pin.setAttribute('cy', rowY);
    drawGuide(focusY);
  }
  let model, speeds, grade, lane, selected, enabled;
  let exposed = 0;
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
  function cancelDrag() {
    cancelAnimationFrame(settleFrame);
    settleFrame = 0;
    // 提交时原节点交给只读过渡层，保留目标速度的宽度和轨道。
    host.removeAttribute('data-dragging');
  }
  function setRails(count) {
    exposed = count;
    pull.hidden = !count;
    if (!count) {
      host.style.removeProperty('--pull-width');
      host.removeAttribute('data-speed-rails');
      pull.replaceChildren();
      return;
    }
    host.dataset.speedRails = String(count);
    host.style.setProperty('--pull-width', (count * extension) / 2 + 'px');
    pull.innerHTML = speeds
      .slice(0, count + 1)
      .map((tier, i) => {
        const x = mirror(base + i * spacing);
        return '<span class="stop" style="left:' + x + 'px">' + speedMark(tier) + '</span>';
      })
      .join('');
  }
  // 小球、读数与提交共用同一速度。拖动期间可提前展示下一条弧，松手后只保留到当前档。
  function preview(index, speed, y = yAt(index), visible = speed) {
    const ok = model.allowed.includes(levels[index]);
    const q = levels.length === 1 ? 0 : (y - margin) / pitch;
    const track = tracks[speed];
    drawGuide(y);
    thumb.setAttribute('transform', `translate(${curveX(y)} ${y})`);
    thumb.style.translate = `${speed * spacing}px 0`;
    if (visible !== exposed || grade === -1) setRails(visible);
    for (let i = 0; i < pull.children.length; i++)
      pull.children[i].classList.toggle('active', i === speed);
    if (index !== grade || speed !== lane) {
      for (const item of tracks) item.el.classList.toggle('active', ok && item === track);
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
        (ok && speed ? ' ' + speedMark(speeds[speed]) : '');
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
      ticks.forEach(({ line, u, v, lift }, i) => {
        const distance = q - i / divisions,
          amount = lift * smooth(1 - Math.abs(distance) / 0.58);
        if (distance >= 0 || amount)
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
    cancelDrag();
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
    const startSpeed = lane;
    const path = start.composedPath();
    const onBoard = path.includes(board);
    // 点顶部速度标记只切速度。标记位于刻度区上方，不能把它当成第一档。
    if (path.includes(pull)) {
      const stops = Array.from(pull.children, (node) => node.getBoundingClientRect());
      return ({ clientX, clientY }) => {
        const speed = stops.findIndex(
          (r) => clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom,
        );
        return speed < 0 ? null : preview(initialGrade, speed, yAt(initialGrade), startSpeed);
      };
    }
    host.setAttribute('data-dragging', '');
    const radius = (16 * rect.width) / w;
    const grabbed =
      onBoard &&
      Math.abs(start.clientX - ball.left - ball.width / 2) <= radius &&
      Math.abs(start.clientY - ball.top - ball.height / 2) <=
        Math.min(radius, (pitch * rect.height) / h / 2);
    const startY = grabbed
      ? yAt(initialGrade)
      : clamp(((start.clientY - rect.top) * h) / rect.height, margin, h - margin);
    const startX = curveX(startY);
    // 只命中按下时已经显示的弧线，按实际曲线而非整列判断。文字和留白保留原速度。
    function hitRail(offset) {
      const i = Math.round(offset / spacing);
      return i >= 0 && i <= startSpeed && Math.abs(offset - i * spacing) <= 16 ? i : null;
    }
    const startOffset = mirror(((start.clientX - rect.left) / rect.width) * w) - startX;
    const pressedRail = grabbed ? startSpeed : onBoard ? hitRail(startOffset) : null;
    const origin = pressedRail ?? startSpeed;
    const inward = onBoard && origin > 0 ? host.parentElement.getBoundingClientRect() : null;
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
      preview(grade, lane, renderedY, exposed);
    }
    function follow(index, speed, y, visible) {
      if (reduced.matches) return preview(index, speed, yAt(index), visible);
      if (Math.abs(previousY - y) > 0.5 || index !== grade) {
        previousY = y;
        lastMove = performance.now();
        if (!settleFrame) {
          lastFrame = lastMove;
          settleFrame = requestAnimationFrame(settle);
        }
      }
      if (index === grade && speed === lane && visible === exposed) return selected;
      return preview(index, speed, renderedY, visible);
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
        cancelDrag();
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
      const axis = curveX(py);
      const target = hitRail(outward - axis);
      const bend = overList ? 0 : axis - startX;
      const sideways = distance - clamp(distance, Math.min(0, bend), Math.max(0, bend));
      // 抓球时以实际按下点为准，分界取直拖和沿弧拖的中点，避免球边缘偏移一档。
      const travel =
        pressedRail !== null ? origin * spacing + distance - bend / 2 : outward - center;
      const pulling =
        last > 0 &&
        (pressedRail !== null
          ? sideways > (exposed > startSpeed ? 3 : 6)
          : (!onBoard || sideways >= firstStep) && travel > spacing * 0.15);
      let speed = origin;
      let visible = startSpeed;
      if (pressedRail === null && target !== null && (!onBoard || sideways >= firstStep)) {
        // 从模型行或档位文字起拖也能明确选中普通弧，不能沿用先前的加速档。
        stepsBack = 0;
        speed = target;
      } else if (pulling) {
        stepsBack = 0;
        speed = snapLane(travel, lane);
        const showUltra =
          last === 2 && (speed === 2 || travel > spacing * (exposed === 2 ? 1.12 : 1.34));
        visible = Math.max(startSpeed, showUltra ? 2 : 1);
      } else if (inward) {
        // 斜拖落在内轨时以落点为准。沿当前弧上滑、竖直拖动和轻微抖动均不降速。
        if (target !== null && target < origin && -sideways >= firstStep - separation) {
          stepsBack = origin - target;
        } else {
          const vertical = Math.abs(py - startY) > 2 * Math.abs(distance);
          const back = vertical && !overList ? 0 : -sideways;
          while (stepsBack < origin && back >= firstStep + stepsBack * spacing) stepsBack++;
          while (stepsBack && back < firstStep + (stepsBack - 1) * spacing - separation)
            stepsBack--;
        }
        speed = origin - stepsBack;
      }
      const index =
        grabbed || pulling
          ? snapGrade(py, grade)
          : clamp(Math.round((py - margin) / pitch), 0, levels.length - 1);
      return follow(index, speed, py, visible);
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
  return { board, show, anchor, startDrag, move, cancelDrag, selection: () => selected };
}
