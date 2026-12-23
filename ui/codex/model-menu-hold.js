/* [INPUT]: 已核实的原生模型菜单、拨盘及其触发按钮。
 * [OUTPUT]: 暂存点选时的列表和拨盘外观，交接或取消时释放。
 * [POS]: 开发版拨盘提交期间的视图交接。仅原菜单参与宿主操作。 [PROTOCOL]: 见 ui/codex/AGENTS.md。 */
import { layoutZoom } from '../shared/typography';

// 调整滑杆时宿主需要暂时切回简版，期间可能多次替换菜单内容。
// 留下原拨盘与不可操作的列表副本，避免把中间视图和空白帧展示给用户。
export function holdDialMenu(menu, host, trigger, detach) {
  const rect = menu.getBoundingClientRect();
  const dial = host.getBoundingClientRect();
  const zoom = menu.currentCSSZoom || layoutZoom(menu);
  const parentZoom = document.body.currentCSSZoom || layoutZoom(document.body);
  const x = Math.min(rect.left, dial.left);
  const y = Math.min(rect.top, dial.top);
  const layer = document.createElement('div');
  layer.popover = 'manual';
  layer.dataset.palbooFeaturesRoot = 'model-dial-hold';
  layer.setAttribute('aria-hidden', 'true');
  Object.assign(layer.style, {
    position: 'fixed',
    inset: 'auto',
    margin: '0',
    border: '0',
    padding: '0',
    overflow: 'hidden',
    pointerEvents: 'auto',
    background: 'transparent',
    zoom: String(zoom / parentZoom),
    left: x / zoom + 'px',
    top: y / zoom + 'px',
    width: (Math.max(rect.right, dial.right) - x) / zoom + 'px',
    height: (Math.max(rect.bottom, dial.bottom) - y) / zoom + 'px',
  });
  function pin(node, box) {
    Object.assign(node.style, {
      position: 'absolute',
      inset: 'auto',
      left: (box.left - x) / zoom + 'px',
      top: (box.top - y) / zoom + 'px',
      width: box.width / zoom + 'px',
      height: box.height / zoom + 'px',
      boxSizing: 'border-box',
      margin: '0',
      zoom: '1',
      transform: 'none',
      animation: 'none',
      transition: 'none',
      pointerEvents: 'none',
    });
    node.inert = true;
  }
  const list = menu.cloneNode(true);
  list.querySelector('[data-palboo-model-dial]')?.remove();
  list.removeAttribute('id');
  list.removeAttribute('role');
  list.removeAttribute('aria-labelledby');
  list.removeAttribute('popover');
  for (const node of list.querySelectorAll('[id]')) node.removeAttribute('id');
  const style = getComputedStyle(menu);
  for (const key of [
    'backgroundColor',
    'color',
    'colorScheme',
    'borderRadius',
    'borderStyle',
    'borderWidth',
    'font',
    'opacity',
    'padding',
    'overflow',
    'scrollbarGutter',
    'display',
    'flexDirection',
    'gap',
  ])
    list.style[key] = style[key];
  Object.assign(list.style, {
    boxShadow: 'none',
    backdropFilter: 'none',
    borderColor: 'transparent',
  });
  pin(list, rect);
  const scrollTop = menu.scrollTop;
  const advanced = '[data-model-picker-view="advanced"]:not([inert]):not([aria-hidden=true])';
  const viewScroll = menu.querySelector(advanced)?.scrollTop;
  detach();
  host.removeAttribute('popover');
  host.removeAttribute('data-palboo-model-dial');
  pin(host, dial);
  layer.append(list, host);
  const lifetime = new AbortController();
  const rule = new CSSStyleSheet();
  const selector = '[role="menu"][aria-labelledby="' + CSS.escape(trigger.id) + '"]';
  rule.replaceSync(`
    ${selector} { opacity:0 !important; pointer-events:none !important }
    ${selector}, ${selector} *, [data-palboo-features-root="model-dial-hold"] * {
      transition:none !important; animation:none !important
    }
  `);
  function dispose() {
    lifetime.abort();
    layer.remove();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== rule);
  }
  try {
    document.body.append(layer);
    layer.showPopover();
    document.adoptedStyleSheets.push(rule);
    list.scrollTop = scrollTop;
    if (viewScroll) list.querySelector(advanced).scrollTop = viewScroll;
    // 提交中再次按下不能穿透到简版控件或聊天页面。
    for (const type of ['pointerdown', 'pointerup', 'click', 'wheel'])
      window.addEventListener(
        type,
        (event) => {
          if (!event.composedPath().includes(layer)) return;
          event.preventDefault();
          event.stopImmediatePropagation();
        },
        { capture: true, passive: false, signal: lifetime.signal },
      );
    return {
      dispose,
      restore(active, nextView) {
        if (active !== menu) return;
        if (scrollTop) active.scrollTop = scrollTop;
        if (viewScroll) nextView.scrollTop = viewScroll;
      },
    };
  } catch {
    dispose();
  }
}
