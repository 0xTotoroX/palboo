/* [INPUT]: 工作台主题变量与本模块 Shadow DOM。
 * [OUTPUT]: gitHistoryStyles，仅插入当前视图的影子根。
 * [POS]: 当前聊天行、图轨、提交详情和操作的局部样式。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md */

export const gitHistoryStyles = `
:host {
  display: block; min-width: 0; min-height: 0; height: 100%; max-height: 100%;
  color: var(--csw-text, var(--buddy-text, inherit)); font: inherit;
  --muted-ink: var(--csw-muted, var(--buddy-muted, color-mix(in srgb, currentColor 72%, transparent)));
  --paper: var(--csw-surface-opaque, var(--buddy-surface, Canvas));
  --tint: var(--csw-hover, color-mix(in srgb, currentColor 7%, transparent));
  --focus: var(--buddy-focus, var(--csw-accent, currentColor));
  --trunk: light-dark(#21857a, #67cdbd);
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.panel { display: flex; flex-direction: column; height: 100%; min-height: 0; line-height: 1.4; }
button {
  appearance: none; font: inherit; color: inherit; background: transparent;
  border: 0; padding: 0; text-align: start; cursor: pointer;
}
button:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
button[aria-disabled="true"] { opacity: .5; cursor: default; }
button:hover:not([aria-disabled="true"]) { background: var(--tint); }
.context {
  flex: none; display: flex; align-items: center; gap: 6px; min-width: 0;
  padding-block: 2px 6px;
}
.context:empty { display: none; }
.identity { min-width: 0; flex: 1; }
.headline, .location { display: flex; align-items: center; gap: .5em; min-width: 0; }
.headline strong { font: 600 1.05em/1.45 ui-monospace, monospace; }
.headline strong, .location span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.current { color: var(--trunk); font-size: .875em; font-weight: 600; flex: none; }
.location { color: var(--muted-ink); font-size: .875em; }
button.location { max-width: 100%; min-height: 28px; gap: 3px; padding-inline: 2px; border-radius: 4px; }
.chevron { display: inline-flex; flex: none; }
.chevron svg { width: 16px; height: 16px; }
.location[aria-expanded="true"] .chevron { transform: rotate(90deg); }
.trees {
  list-style: none; flex: none; min-height: 0; max-height: min(46%, 14em);
  overflow: auto; overscroll-behavior: contain; margin: 0 0 4px; padding: 0 2px;
  border-block-end: 1px solid var(--csw-divider, color-mix(in srgb, currentColor 12%, transparent));
}
.tree-row {
  display: flex; align-items: center; justify-content: space-between; gap: 4px; width: 100%;
  min-height: 32px; padding: 3px 6px; border-radius: 5px; overflow-wrap: anywhere;
}
.tree-content { display: grid; min-width: 0; gap: 1px; }
.tree-identity { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 .5em; }
.tree-identity strong { font-weight: 550; }
.tree-identity code { font-size: .875em; }
.relation { font-size: .875em; color: var(--muted-ink); }
.commit:focus { background: var(--tint); }
.context-mark {
  flex: 0 0 12px; height: 12px; margin-inline: 6px 3px;
  border: 3px solid var(--trunk); border-radius: 50%; background: var(--paper);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--trunk) 16%, transparent);
}
.icon, .back { display: inline-flex; align-items: center; justify-content: center; border-radius: 6px; }
.icon { margin-inline-start: auto; width: 28px; height: 28px; flex: none; }
.icon svg, .back svg { width: 18px; height: 18px; flex: none; }
.scroll { min-width: 0; min-height: 0; flex: 1 1 auto; overflow: auto; overscroll-behavior: contain; }
.log { container-type: inline-size; }
.log ol { list-style: none; margin: 0; padding: 0; min-width: calc(var(--max-gutter) + min(9em, 55cqi)); }
.commit {
  display: grid; grid-template-columns: var(--gutter) minmax(0,1fr); align-items: center;
  width: 100%; min-height: 36px; border-radius: 5px;
}
.drawing { position: relative; align-self: stretch; pointer-events: none; }
.drawing > svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.point {
  position: absolute; top: 50%; left: var(--node-x); transform: translate(-50%,-50%);
  width: 9px; height: 9px; border-radius: 50%; background: var(--ink);
}
.point.is-head, .point.is-merge, .point.is-root {
  width: 12px; height: 12px; border: 2px solid var(--ink); background: var(--paper);
}
.point.is-merge::after, .point.is-head::after {
  content: ''; position: absolute; inset: 1px; border-radius: 50%; background: var(--core, var(--ink));
}
.copy { min-width: 0; padding: 5px 4px 5px 0; display: flex; align-items: baseline; gap: .25em .5em; flex-wrap: wrap; }
.subject { overflow-wrap: anywhere; }
.refs { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: .2em .35em; max-width: 100%; }
.ref {
  display: inline-flex; align-items: baseline; gap: .25em; max-width: 100%;
  font-size: .85em; line-height: 1.4; padding: 0 .35em; border-radius: 4px;
  color: var(--muted-ink); background: var(--tint); overflow-wrap: anywhere;
}
.ref.branch { color: var(--ink, var(--trunk)); font-family: ui-monospace, monospace; }
.ref svg { width: 1em; height: 1em; flex: none; align-self: center; }
.sr { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.more, .back { min-height: 28px; padding: 3px 6px; border-radius: 5px; }
.more { display: block; margin: 6px auto; }
.back { gap: 4px; color: var(--muted-ink); }
.detail { padding: 2px 3px; overflow-wrap: anywhere; user-select: text; }
h3 { font: inherit; font-weight: 600; margin: .65em 0; }
dl { display: grid; grid-template-columns: fit-content(32%) minmax(0,1fr); gap: .5em .8em; margin: .8em 0; }
dt { color: var(--muted-ink); }
dd { margin: 0; }
dd code { display: block; font-size: .9em; overflow-wrap: anywhere; }
.empty { margin: auto; padding: .5em; text-align: center; font-size: max(14px,.875em); color: var(--muted-ink); }
.limit { text-align: center; margin: .55em 0; color: var(--muted-ink); font-size: .875em; }
.notice { margin: 2px 0; font-size: .875em; color: var(--error-foreground, currentColor); }
@media (forced-colors: active) {
  .drawing path { stroke: CanvasText; }
  .point, .context-mark { border: 2px solid CanvasText; background: Canvas; }
  .point.is-merge::after, .point.is-head::after { background: CanvasText; }
}
`;
