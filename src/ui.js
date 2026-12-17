import { LANGUAGES } from "./rose/data/languages";

const $ = (id) => document.getElementById(id);
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const pad = (s, n) => (s.length >= n ? s.slice(0, n) : s + " ".repeat(n - s.length));

// ---------- terminal script: [time, html] ----------
let LOG = [];
export function buildLog(spots, spotStart, spotDur, finalAt) {
  const L = [
    [0.05, `<span class="d">▸</span> loading noto scripts ············· <span class="ok">ok</span>`],
    [0.3, `<span class="d">▸</span> packing glyph atlas 4096² ········· <span class="ok">ok</span>`],
  ];
  // stream every language as it lands in the bud
  const t0 = 0.55, t1 = 5.2;
  LANGUAGES.forEach((l, i) => {
    const t = t0 + ((t1 - t0) * i) / LANGUAGES.length;
    L.push([t, `<span class="ok">+</span> ${esc(pad(l.name.toLowerCase(), 16))} <span class="n">${esc(l.phrase)}</span>`]);
  });
  L.push([3.0, `<span class="k">sculpt</span> weaving 4,800 silhouette &amp; depth words`]);
  L.push([5.5, `<span class="k">reveal</span> illuminating 17,386 portrait phrases`]);
  L.push([8.0, `<span class="d">▸</span> 3D relief normals · true color bloom`]);
  L.push([10.5, `<span class="d">▸</span> macro pass · portrait typography`]);
  L.push([14.5, `<span class="d">▸</span> depth orbit · sculptural volume`]);
  L.push([17.0, `<span class="d">▸</span> hero settle · full silhouette`]);
  spots.forEach((s, i) => {
    L.push([spotStart + i * spotDur, `<span class="k">read</span>  ${esc(pad(s.name.toLowerCase(), 10))} → <span class="n">${esc(s.phrase)}</span>`]);
  });
  L.push([finalAt, `<span class="ok">✓</span> 22,186 phrases · 117 languages · 1 portrait`]);
  L.push([finalAt + 0.9, `<span class="k">love</span>  no translation needed`]);
  LOG = L.sort((a, b) => a[0] - b[0]);
}

const VISIBLE_LINES = 9;
let lastLogKey = "";

export function updateUI(t, snap, duration, extra) {
  $("sent").textContent = snap.sentenceCount.toLocaleString("en-US");
  $("langs").textContent = String(snap.languageCount);

  // phase chips: reached = on, latest reached = now
  const chips = [...document.querySelectorAll("#chips span")];
  let cur = -1;
  chips.forEach((c, i) => { const on = t >= parseFloat(c.dataset.from); c.classList.toggle("on", on); if (on) cur = i; });
  chips.forEach((c, i) => c.classList.toggle("now", i === cur));

  const s = Math.floor(Math.min(t, duration));
  $("timer").textContent = `00:${String(s).padStart(2, "0")}`;
  $("progress").style.width = `${Math.min(100, (t / duration) * 100)}%`;

  // quote
  const q = extra.quote;
  $("quote").style.opacity = q.toFixed(3);
  $("quote").style.transform = `translateY(${(1 - q) * 10}px)`;

  // language spotlight card
  const spot = $("spot");
  if (extra.spot && extra.spot.alpha > 0.001) {
    if ($("spotLang").textContent !== extra.spot.name) {
      $("spotLang").textContent = extra.spot.name;
      $("spotNative").textContent = extra.spot.phrase;
      $("spotNative").style.fontFamily = extra.spot.fontFamily;
      $("spotNative").dir = extra.spot.rtl ? "rtl" : "ltr";
    }
    spot.style.opacity = extra.spot.alpha.toFixed(3);
    spot.style.transform = `translateY(${(1 - extra.spot.alpha) * 12}px)`;
  } else spot.style.opacity = "0";

  // terminal
  let n = 0;
  while (n < LOG.length && LOG[n][0] <= t) n++;
  const blink = Math.floor(t * 2) % 2 === 0;
  const key = n + ":" + blink;
  if (key !== lastLogKey) {
    lastLogKey = key;
    const lines = LOG.slice(Math.max(0, n - VISIBLE_LINES), n).map((l) => `<div>${l[1]}</div>`);
    lines.push(`<div><span class="d">›</span>${blink ? '<span class="caret"></span>' : ""}</div>`);
    $("log").innerHTML = lines.join("");
  }
}
