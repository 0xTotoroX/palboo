/* [INPUT]: 工作台主题变量、图的最大轨道宽度与本模块 Shadow DOM。
 * [OUTPUT]: gitHistoryStyles，仅插入当前视图的影子根。
 * [POS]: 面包屑、工作树操作、提交图和详情页的文件、元数据与对照列表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 AGENTS.md */

export const gitHistoryStyles = `
:host {
  display: block; min-width: 0; min-height: 0; height: 100%; max-height: 100%;
  color: var(--csw-text, var(--buddy-text, inherit)); font: inherit;
  --muted-ink: var(--csw-muted, var(--buddy-muted, color-mix(in srgb, currentColor 72%, transparent)));
  --paper: var(--csw-surface-opaque, var(--buddy-surface, Canvas));
  --tint: var(--csw-hover, color-mix(in srgb, currentColor 7%, transparent));
  --focus: var(--buddy-focus, var(--csw-accent, currentColor));
  --head-ink: var(--csw-accent, var(--buddy-accent, currentColor));
  --track: color-mix(in srgb, var(--csw-text, var(--buddy-text, currentColor)) 46%, var(--paper));
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.panel { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; line-height: 1.4; }
button {
  appearance: none; font: inherit; color: inherit; background: transparent;
  border: 0; padding: 0; text-align: start; cursor: pointer;
}
button:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
button[aria-disabled="true"] { opacity: .5; cursor: default; }
button:hover:not([aria-disabled="true"]), .commit:focus { background: var(--tint); }

.context { flex: none; display: flex; align-items: center; gap: 4px; min-width: 0; padding-block-end: 4px; }
.context:empty { display: none; }
.location {
  display: flex; align-items: center; gap: .4em; min-width: 0; min-height: 28px;
  max-width: 100%; padding: 2px 4px; border-radius: 5px;
}
.repo-name, .branch-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.repo-name { font-weight: 600; }
.branch-name { font-size: .9em; }
.separator, .chevron { flex: none; color: var(--muted-ink); }
.chevron { display: inline-flex; }
.chevron svg { width: 16px; height: 16px; }
.location[aria-expanded="true"] .chevron { transform: rotate(180deg); }
.trees {
  list-style: none; flex: none; min-height: 0; max-height: min(46%, 14em);
  overflow: auto; overscroll-behavior: contain; margin: 0 0 4px; padding: 0 2px 4px;
  border-block-end: 1px solid var(--csw-divider, color-mix(in srgb, currentColor 12%, transparent));
}
.tree-item { display: flex; align-items: center; gap: 4px; }
.tree-row {
  display: flex; flex: 1; min-width: 0; align-items: center; justify-content: space-between;
  gap: 4px; min-height: 32px; padding: 3px 4px; border-radius: 5px;
}
.tree-content { display: grid; min-width: 0; gap: 1px; overflow-wrap: anywhere; }
.tree-identity { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 .5em; }
.tree-identity strong { font-weight: 550; }
.tree-identity code, .relation, .tree-compare { font-size: .875em; }
.relation, .tree-compare { color: var(--muted-ink); }
.tree-compare { flex: none; min-height: 28px; padding: 2px 6px; border-radius: 5px; }
.icon, .back { display: inline-flex; align-items: center; justify-content: center; border-radius: 6px; }
.icon, .back { width: 28px; height: 28px; flex: none; }
.icon { margin-inline-start: auto; }
.icon svg, .back svg { width: 18px; height: 18px; flex: none; }
.scroll { min-width: 0; min-height: 0; flex: 1 1 auto; overflow: auto; overscroll-behavior: contain; }
.log, .detail { container-type: inline-size; }
.log ol { list-style: none; margin: 0; padding: 0; min-width: calc(var(--max-gutter) + min(9em, 55cqi)); }
.commit {
  display: grid; grid-template-columns: var(--max-gutter) minmax(0,1fr); align-items: center;
  width: 100%; min-height: 36px; border-radius: 5px;
}
.drawing { --node-size: 10px; position: relative; align-self: stretch; pointer-events: none; }
.drawing:has(> .point.is-head) { --node-size: 11px; }
.drawing > svg {
  position: absolute; top: 0; left: 0; height: 100%; color: var(--track);
  mask-image: radial-gradient(
    circle at var(--node-x) 50%,
    transparent calc(var(--node-size) / 2 - 1px),
    #000 calc(var(--node-size) / 2 - .5px)
  );
}
.point {
  position: absolute; top: 50%; left: var(--node-x); transform: translate(-50%,-50%);
  width: var(--node-size); height: var(--node-size);
  border-radius: 50%; border: 1.5px solid var(--muted-ink);
}
.point.is-head { background: var(--head-ink); border-color: var(--head-ink); }
.copy { min-width: 0; padding: 5px 4px 5px 0; display: flex; align-items: baseline; gap: .15em .45em; flex-wrap: wrap; }
.subject { min-width: 0; overflow-wrap: anywhere; }
.ref {
  display: inline-flex; align-items: center; gap: .25em; max-width: 100%; min-width: 0;
  font: .85em/1.4 ui-monospace, monospace; padding: 0 .35em; border-radius: 4px;
  color: var(--muted-ink); background: var(--tint);
}
.ref > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ref svg { width: 1em; height: 1em; flex: none; }
.sr { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.more { min-height: 28px; padding: 3px 6px; border-radius: 5px; }
.more { display: block; margin: 6px auto; }
.back { color: var(--muted-ink); }

/* The detail restores a pixel offset. Wrapping rows in a narrower pane must keep it. */
.detail { padding: 2px 3px; overflow-wrap: anywhere; overflow-anchor: none; user-select: text; }
.detail h3, .detail h4 { font: inherit; font-weight: 600; margin: 0; }
.detail h3 { margin-block: .4em .7em; }
.detail h4 { margin-block-end: .35em; }
.file-changes, .compare-side { margin: .75em 0 1em; }
.file-list, .compare-list { list-style: none; margin: 0; padding: 0; }
.file-row, .compare-row {
  display: grid; grid-template-columns: minmax(0,1fr) auto;
  align-items: baseline; gap: .6em; padding-block: .22em;
}
.file-path { min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; font-size: .9em; }
.file-stats, .compare-id { color: var(--muted-ink); font-size: .85em; font-variant-numeric: tabular-nums; }
.file-stats { white-space: pre-wrap; }
.detail-status { color: var(--muted-ink); margin: .25em 0; }
.metadata { display: grid; grid-template-columns: fit-content(32%) minmax(0,1fr); gap: .5em .8em; margin: .8em 0; }
.metadata dt { color: var(--muted-ink); }
.metadata dd { min-width: 0; margin: 0; }
.metadata code { display: block; font-size: .9em; overflow-wrap: anywhere; }
@container (max-width: 13em) {
  .metadata { grid-template-columns: minmax(0,1fr); gap: .1em; }
  .metadata dd + dt { margin-top: .45em; }
  .file-row, .compare-row { display: flex; flex-wrap: wrap; gap: 0 .5em; }
}
.empty { margin: auto; padding: .5em; text-align: center; font-size: max(14px,.875em); color: var(--muted-ink); }
.limit { text-align: center; margin: .55em 0; color: var(--muted-ink); font-size: .875em; }
@media (prefers-reduced-motion: no-preference) {
  .location .chevron { transition: transform 120ms ease-out; }
}
@media (forced-colors: active) {
  .drawing { forced-color-adjust: none; }
  .drawing > svg { color: CanvasText; }
  .point { border-color: CanvasText; background: Canvas; }
  .point.is-head { border-color: Highlight; background: Highlight; }
  button:focus-visible { outline-color: Highlight; }
}
`;
