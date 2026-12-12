/** Trajectory visualisation: the workspace as an animated window manager.
 *
 * A serialized prompt tells you what the model read; it does not tell you what
 * the context was *doing*. This draws each recorded frame as the context really
 * is — one vertical column of windows, each block as tall as the lines it
 * spends — and animates between them. Windows keep their identity across steps,
 * so opening, closing, resizing and a window dropping out of the context are
 * things you watch happen.
 *
 * Deliberately not a 2-D screen. An earlier version drew a horizontal strip with
 * a panning camera, which looked like a window manager and lied about the
 * medium: a context has one dimension, and the only quantity worth showing as
 * length is tokens.
 *
 * Output is one self-contained HTML file: no build step, no network, no deps.
 */

import type { Frame } from "@bottega/core/trajectory.ts";
import type { WorkspaceConfig } from "@bottega/core/workspace.ts";

interface TraceMeta {
	name: string;
	config: WorkspaceConfig;
}

/** Embed JSON in a <script> without letting the payload close the tag. */
export function embed(value: unknown): string {
	return JSON.stringify(value)
		.replace(/</g, "\\u003c")
		.replace(/\u2028/g, "\\u2028")
		.replace(/\u2029/g, "\\u2029");
}
const STYLE = `
:root {
  --bg: #0e1116; --panel: #151a22; --edge: #232b38; --ink: #d7dde8; --dim: #7d8798;
  --accent: #6ea8ff; --warm: #ffb454; --good: #7ee0a8;
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--bg); color: var(--ink);
  font: 13px/1.5 ui-sans-serif, -apple-system, "Segoe UI", sans-serif;
}
header {
  display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap;
  padding: 14px 22px; border-bottom: 1px solid var(--edge);
}
header h1 { font-size: 15px; margin: 0; font-weight: 600; }
header .meta { color: var(--dim); font-size: 12px; }
header code { color: var(--accent); font-family: ui-monospace, Menlo, monospace; }

/* -- the stage: the context as one vertical column ------------------------- */
#stage {
  position: relative; height: 66vh; min-height: 380px; overflow: hidden;
  background: radial-gradient(120% 80% at 50% 0%, #131924 0%, var(--bg) 70%);
}
#camera { position: absolute; inset: 0; transform-origin: 50% 0; transition: transform .55s cubic-bezier(.4,.1,.2,1); }
#column { position: absolute; top: 0; left: 50%; transition: transform .55s cubic-bezier(.4,.1,.2,1); }

.win {
  position: absolute; left: 0; border-radius: 5px; overflow: hidden;
  background: var(--panel); border: 1px solid var(--edge);
  transition: top .55s cubic-bezier(.4,.1,.2,1), height .55s cubic-bezier(.4,.1,.2,1),
              opacity .35s ease, filter .45s ease, box-shadow .35s ease, border-color .35s ease;
}
.win .bar {
  display: flex; gap: 6px; align-items: center; white-space: nowrap;
  padding: 0 6px; height: 15px; font: 600 9px/15px ui-monospace, Menlo, monospace;
  background: #1b2230; border-bottom: 1px solid var(--edge);
}
.win .bar .dot { width: 5px; height: 5px; border-radius: 50%; flex: none; }
.win .bar .ttl { overflow: hidden; text-overflow: ellipsis; }
.win .bar .cost { margin-left: auto; color: var(--dim); font-weight: 400; }
.win pre {
  margin: 0; padding: 1px 6px; font-family: ui-monospace, Menlo, monospace;
  color: #b9c2d0; white-space: pre; overflow: hidden;
}
.win.focused { box-shadow: 0 0 0 1.5px var(--accent); border-color: var(--accent); }
.win.repainted { border-color: #6b4a20; }
.win.repainted .bar { background: #3a2a17; }
.win.repainted .bar .paint { color: var(--warm); }
.win .paint { color: #46506a; }
.win.locked { border-color: #3a4a63; }
.win.locked .bar { background: #182233; }
/* Off screen: still in the workspace, contributing nothing to the context. */
.win.offscreen { opacity: .32; filter: grayscale(1); }
.win.offscreen pre { display: none; }
.win.entering { opacity: 0; transform: translateY(10px); }
.win.leaving { opacity: 0; }

/* The context boundary: everything drawn inside it is this turn's prompt. */
#bounds {
  position: absolute; left: 50%; pointer-events: none;
  border: 1px solid rgba(110,168,255,.45); border-radius: 8px;
  transition: top .55s cubic-bezier(.4,.1,.2,1), height .55s cubic-bezier(.4,.1,.2,1),
              width .55s cubic-bezier(.4,.1,.2,1), transform .55s cubic-bezier(.4,.1,.2,1);
}
#bounds::before {
  content: "IN CONTEXT"; position: absolute; top: -7px; left: 10px; padding: 0 6px;
  background: #10141b; color: var(--accent); font: 600 8px/14px ui-monospace, Menlo, monospace;
  letter-spacing: .12em;
}

/* -- transport ------------------------------------------------------------- */
#transport {
  display: flex; align-items: center; gap: 12px; padding: 10px 22px;
  border-top: 1px solid var(--edge); border-bottom: 1px solid var(--edge); background: #11151c;
}
button {
  background: #1c2331; color: var(--ink); border: 1px solid var(--edge); border-radius: 5px;
  padding: 5px 11px; font: 12px ui-sans-serif, sans-serif; cursor: pointer;
}
button:hover { border-color: var(--accent); color: #fff; }
#pos { font: 12px ui-monospace, Menlo, monospace; color: var(--dim); min-width: 96px; }
input[type=range] { flex: 1; accent-color: var(--accent); }

/* -- token timeline -------------------------------------------------------- */
#tokens { display: flex; align-items: flex-end; gap: 2px; height: 54px; padding: 8px 22px; }
#tokens .col { flex: 1; min-width: 3px; cursor: pointer; display: flex; flex-direction: column; justify-content: flex-end; }
#tokens .col .fresh { background: var(--warm); border-radius: 1px 1px 0 0; }
#tokens .col .reused { background: #2f5aa0; }
#tokens .col .sys { background: #2a3446; }
#tokens .col.on .fresh { background: #fff; }
#tokens .col:hover .fresh { background: var(--good); }

/* -- caption --------------------------------------------------------------- */
#caption { padding: 12px 22px 24px; border-top: 1px solid var(--edge); }
#caption .step { color: var(--accent); font: 600 12px ui-monospace, Menlo, monospace; }
#caption .say { margin: 6px 0 0; }
#caption ul { margin: 8px 0 0; padding: 0; list-style: none; }
#caption li { padding: 2px 0; font: 12px ui-monospace, Menlo, monospace; color: var(--dim); }
#caption li b { color: var(--warm); font-weight: 600; }
#caption li span { color: #93a0b4; }
.legend { color: var(--dim); font-size: 11px; padding: 0 22px 18px; }
.legend i { font-style: normal; color: var(--accent); }
`;

// Latin-1 only, anything above it written as a \u escape the page decodes:
// esbuild cannot escape a raw template, and a host that runs bottega.cjs
// from a Latin-1 source (Raft's single-file Computer) refuses the file
// over one character above U+00FF.
const SCRIPT = String.raw`
const APP_COLOR = {
  chat: "#6ea8ff", files: "#7ee0a8", editor: "#ffb454", terminal: "#74d8e6",
  journal: "#d99bff", notes: "#e6d074", tasks: "#f0a0c0", board: "#b8c0ff", slack: "#8ad0a0",
};
const WIDTH = 620, LINE_H = 9.6, BAR = 15, GAP = 10, PAD = 26;

const stage = document.getElementById("stage");
const camera = document.getElementById("camera");
const column = document.getElementById("column");
const bounds = document.getElementById("bounds");
const slider = document.getElementById("slider");
const pos = document.getElementById("pos");
const caption = document.getElementById("caption");
const tokensEl = document.getElementById("tokens");
const playBtn = document.getElementById("play");

const els = new Map();
let index = 0, timer = null;

/**
 * The context is one-dimensional, so the picture is one column: each window a
 * block, stacked in the order the model reads them, with height proportional to
 * the lines it actually spends. Watching it across steps is watching the
 * context breathe.
 */
function layout(frame) {
  const inContext = frame.windows.filter(w => w.onScreen);
  const outside = frame.windows.filter(w => !w.onScreen);
  // Paint order for what is in context; the rest listed after, collapsed.
  const order = [...inContext].sort((a, b) => a.paint - b.paint);
  const boxes = new Map();
  let y = 0;
  for (const w of order.concat(outside)) {
    const h = w.onScreen ? BAR + Math.max(1, w.lines.length) * LINE_H + 3 : BAR;
    boxes.set(w.id, { y, h, w });
    y += h + GAP;
  }
  const contextHeight = order.reduce((sum, w) => sum + boxes.get(w.id).h + GAP, 0) - GAP;
  return { boxes, total: Math.max(y - GAP, 1), contextHeight: Math.max(contextHeight, 1) };
}

function draw(i) {
  index = Math.max(0, Math.min(FRAMES.length - 1, i));
  const frame = FRAMES[index];
  const { boxes, total, contextHeight } = layout(frame);

  // Fit the whole column, so every step shows the entire context at once.
  const scale = Math.max(0.2, Math.min(1.35, Math.min(
    (stage.clientHeight - PAD * 2) / total,
    (stage.clientWidth - PAD * 2) / WIDTH,
  )));
  camera.style.transform = "scale(" + scale + ")";
  column.style.transform = "translate(" + (-WIDTH / 2) + "px," + (PAD / scale) + "px)";
  bounds.style.width = (WIDTH + 16) + "px";
  bounds.style.height = (contextHeight + 16) + "px";
  bounds.style.top = (PAD - 8 * scale) + "px";
  bounds.style.transform = "translateX(" + (-(WIDTH + 16) / 2 * scale) + "px) scale(" + scale + ")";
  bounds.style.transformOrigin = "50% 0";

  const seen = new Set();
  for (const w of frame.windows) {
    seen.add(w.id);
    const box = boxes.get(w.id);
    let el = els.get(w.id);
    if (!el) {
      el = document.createElement("div");
      el.className = "win entering";
      el.innerHTML = '<div class="bar"><span class="dot"></span><span class="ttl"></span>'
        + '<span class="cost"></span><span class="paint"></span></div><pre></pre>';
      column.appendChild(el);
      els.set(w.id, el);
      requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove("entering")));
    }
    const repainted = (frame.damaged || []).indexOf(w.id) >= 0;
    el.classList.remove("leaving");
    el.classList.toggle("offscreen", !w.onScreen);
    el.classList.toggle("focused", !!w.focused);
    el.classList.toggle("locked", !!w.locked);
    el.classList.toggle("repainted", repainted && w.onScreen);
    el.style.width = WIDTH + "px";
    el.style.top = box.y + "px";
    el.style.height = box.h + "px";
    const color = APP_COLOR[w.app] || "#9aa6bb";
    el.querySelector(".dot").style.background = color;
    const place = "#" + (w.column + 1);
    el.querySelector(".ttl").textContent = w.id + " " + w.app + " " + place + ((w.title || w.holding) ? " · " + (w.title || w.holding) : "");
    el.querySelector(".ttl").style.color = color;
    el.querySelector(".cost").textContent = w.onScreen
      ? "~" + w.cost + "/" + w.budget + " tok"
      : "not in context";
    el.querySelector(".paint").textContent = w.onScreen ? (repainted ? " REPAINT" : " CACHED") : "";
    const pre = el.querySelector("pre");
    pre.style.fontSize = (LINE_H * 0.8).toFixed(2) + "px";
    pre.style.lineHeight = LINE_H + "px";
    pre.textContent = w.lines.join("\n");
  }
  for (const [id, el] of els) {
    if (seen.has(id)) continue;
    el.classList.add("leaving");
    setTimeout(() => { el.remove(); els.delete(id); }, 400);
  }

  slider.value = String(index);
  pos.textContent = "step " + frame.step + " / " + FRAMES[FRAMES.length - 1].step;
  renderCaption(frame);
  for (const col of tokensEl.children) col.classList.toggle("on", Number(col.dataset.i) === index);
}

function renderCaption(frame) {
  const bits = ['<span class="step">step ' + frame.step + '</span> '
    + '<span style="color:var(--dim)">context ~' + frame.promptTokens + ' tok'
    + ' + system ~' + frame.systemTokens + ' tok'
    + ' · prefix reused ~' + (frame.reusablePrefixTokens || 0) + ' tok ('
    + Math.round((frame.reusablePrefixShare || 0) * 100) + '%)'
    + (frame.usage ? ' · billed in=' + frame.usage.input + ' out=' + frame.usage.output : '')
    + '</span>'];
  if (frame.text && frame.text.trim()) bits.push('<p class="say">' + esc(frame.text.trim()) + '</p>');
  if (frame.actions && frame.actions.length) {
    bits.push('<ul>' + frame.actions.map(a =>
      '<li><b>' + esc(a.name) + '</b> ' + esc(compact(a.arguments)) + '<br><span>\u2192 ' + esc(a.note) + '</span></li>'
    ).join("") + '</ul>');
  } else {
    bits.push('<ul><li><span>(final state)</span></li></ul>');
  }
  caption.innerHTML = bits.join("");
}

function compact(args) {
  const s = JSON.stringify(args || {});
  return s.length > 220 ? s.slice(0, 219) + "\u2026" : s;
}
function esc(s) {
  return String(s).replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}

function buildTokenTimeline() {
  const max = Math.max(...FRAMES.map(f => f.promptTokens + f.systemTokens), 1);
  FRAMES.forEach((f, i) => {
    const col = document.createElement("div");
    col.className = "col";
    col.dataset.i = String(i);
    const reused = Math.min(f.promptTokens, f.reusablePrefixTokens || 0);
    col.title = "step " + f.step + " · context ~" + f.promptTokens + " tok (" + reused + " reused)";
    for (const [cls, val] of [["fresh", f.promptTokens - reused], ["reused", reused], ["sys", f.systemTokens]]) {
      const d = document.createElement("div");
      d.className = cls;
      d.style.height = (val / max * 38) + "px";
      col.appendChild(d);
    }
    col.onclick = () => { stop(); draw(i); };
    tokensEl.appendChild(col);
  });
}

function stop() { if (timer) { clearInterval(timer); timer = null; playBtn.textContent = "\u25b6 play"; } }
function play() {
  if (timer) return stop();
  playBtn.textContent = "\u275a\u275a pause";
  timer = setInterval(() => { if (index >= FRAMES.length - 1) return stop(); draw(index + 1); }, 1700);
}

slider.max = String(FRAMES.length - 1);
slider.oninput = () => { stop(); draw(Number(slider.value)); };
playBtn.onclick = play;
document.getElementById("prev").onclick = () => { stop(); draw(index - 1); };
document.getElementById("next").onclick = () => { stop(); draw(index + 1); };
document.getElementById("first").onclick = () => { stop(); draw(0); };
document.getElementById("last").onclick = () => { stop(); draw(FRAMES.length - 1); };
addEventListener("keydown", e => {
  // Let focused transport controls handle their native keyboard actions.
  if (e.target !== document.body) return;
  if (e.key === "ArrowLeft") { e.preventDefault(); stop(); draw(index - 1); }
  else if (e.key === "ArrowRight") { e.preventDefault(); stop(); draw(index + 1); }
  else if (e.key === " ") { e.preventDefault(); play(); }
});
addEventListener("resize", () => draw(index));

buildTokenTimeline();
draw(0);
`;

export function renderTraceHtml(meta: TraceMeta, frames: Frame[]): string {
	const last = frames.at(-1);
	const peak = Math.max(0, ...frames.map((f) => f.promptTokens));
	const cost = frames.reduce((sum, f) => sum + (f.usage?.cost ?? 0), 0);
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>bottega · ${meta.name} · trajectory</title>
<style>${STYLE}</style>
</head><body>
<header>
  <h1>bottega · ${meta.name}</h1>
  <span class="meta"><code>${meta.config.provider}/${meta.config.model ?? "-"}</code></span>
  <span class="meta">${frames.length} frame(s) · ${last?.step ?? 0} step(s)</span>
  <span class="meta">peak screen ~${peak} tok${cost ? ` · $${cost.toFixed(4)}` : ""}</span>
  <span class="meta">paint ${meta.config.order ?? "stable"}</span>
</header>

<div id="stage">
  <div id="camera"><div id="column"></div></div>
  <div id="bounds"></div>
</div>

<div id="transport">
  <button id="first" aria-label="First step">⏮</button>
  <button id="prev" aria-label="Previous step">◀</button>
  <button id="play">▶ play</button>
  <button id="next" aria-label="Next step">▶</button>
  <button id="last" aria-label="Last step">⏭</button>
  <span id="pos"></span>
  <input id="slider" aria-label="Trace step" type="range" min="0" value="0" step="1">
</div>

<div id="tokens"></div>

<div id="caption"></div>
<p class="legend">
  The column <i>is</i> the context, top to bottom in the order the model reads it, each block as
  tall as the tokens it spends. Inside the lit boundary is this turn's prompt; collapsed grey
  windows still exist, with all their state, and cost nothing.
  <i>CACHED</i> / <i>REPAINT</i> is damage tracking: unchanged windows are written first so they
  stay a byte-identical prefix, and only the repainted tail has to be re-read. Bars above, bottom
  to top: static system prefix, reused prefix, fresh tokens. ← / → to step, space to play.
</p>

<script>const FRAMES = ${embed(frames)};</script>
<script>${SCRIPT}</script>
</body></html>
`;
}
