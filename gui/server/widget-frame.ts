import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { FLOW_RUNTIME, KIT_CSS } from "./widget-flow.ts";
import { VIEW_CSS, VIEW_RUNTIME } from "./widget-view.ts";

// Les polices de l'app, intégrées : le cadre n'a droit qu'aux sources data: (font-src) et ne peut rien charger de l'app.
function embeddedFont(family: string, file: string): string {
  try {
    const data = readFileSync(createRequire(import.meta.url).resolve(file)).toString("base64");
    return `@font-face { font-family: "${family}"; font-style: normal; font-weight: 100 900; font-display: swap; src: url(data:font/woff2;base64,${data}) format("woff2"); }`;
  } catch {
    return "";
  }
}
const FONTS = embeddedFont("Geist Variable", "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2")
  + embeddedFont("Geist Mono Variable", "@fontsource-variable/geist-mono/files/geist-mono-latin-wght-normal.woff2");

// Cadre des widgets d'agent : un seul fichier, servi avec sa propre politique de contenu.
// La page l'ouvre en `sandbox="allow-scripts"` (origine opaque) : aucun sous-fichier ne passerait
// `Cross-Origin-Resource-Policy: same-origin`, d'où le kit `octave` écrit en ligne.

/** Politique du cadre : isolé même ouvert seul, scripts et styles en ligne permis, aucune connexion, aucun cadre imbriqué. */
export function widgetFrameCsp(origins: string[]): string {
  return ["sandbox allow-scripts", "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", "img-src data: blob:", "font-src data:",
    "media-src data: blob:", "connect-src 'none'", "frame-src 'none'", "worker-src 'none'", "base-uri 'none'", "form-action 'none'",
    `frame-ancestors ${origins.join(" ") || "'none'"}`].join("; ");
}

// Le kit tourne dans l'iframe. Il ne fait confiance qu'aux messages de la fenêtre parente,
// et n'envoie que des messages marqués `octave: 1` : la page vérifie la source de son côté.
const runtime = String.raw`(() => {
  "use strict";
  const host = window.parent;
  let data = null, theme = { mode: "dark", vars: {} }, mounted = false, nextSub = 0;
  const listeners = { data: new Set(), theme: new Set() };
  const subscriptions = new Map();
  const post = message => host.postMessage(Object.assign({ octave: 1 }, message), "*");
  const errors = document.getElementById("octave-errors");
  function report(error) {
    const message = String((error && (error.stack || error.message)) || error).slice(0, 800);
    post({ type: "error", message });
    const line = document.createElement("div");
    line.textContent = "Widget error: " + message.split("\n")[0];
    errors.append(line);
  }
  function safe(fn, value) { try { fn(value); } catch (error) { report(error); } }
  window.addEventListener("error", event => report(event.error || event.message));
  window.addEventListener("unhandledrejection", event => report(event.reason));
${FLOW_RUNTIME}
${VIEW_RUNTIME}
  const octave = Object.freeze({
    get data() { return data; },
    get theme() { return theme; },
    on(name, fn) {
      if (!listeners[name] || typeof fn !== "function") throw new TypeError("octave.on('data' | 'theme', callback)");
      listeners[name].add(fn);
      if (name === "data" && data !== null) queueMicrotask(() => safe(fn, data));
      return () => listeners[name].delete(fn);
    },
    subscribe(topic, fn) {
      if (typeof topic !== "string" || typeof fn !== "function") throw new TypeError("octave.subscribe(topic, callback)");
      const id = ++nextSub;
      subscriptions.set(id, fn);
      post({ type: "subscribe", id, topic });
      return () => { subscriptions.delete(id); post({ type: "unsubscribe", id }); };
    },
    emit(name, value) {
      if (typeof name !== "string" || !name) throw new TypeError("octave.emit(name, value)");
      let json;
      try { json = JSON.stringify(value === undefined ? null : value); } catch { throw new TypeError("octave.emit requires a JSON value."); }
      if (json.length > 16384) throw new RangeError("octave.emit accepts at most 16,384 UTF-16 code units of JSON.");
      post({ type: "emit", name: name.slice(0, 64), value: JSON.parse(json) });
    },
    draft(text) { post({ type: "draft", text: String(text).slice(0, 4096) }); },
    flow(target, spec) { return createFlow(target, spec); },
    view(target, payload) { return createView(target, payload); },
  });
  Object.defineProperty(window, "octave", { value: octave });
  function applyTheme(next) {
    theme = next && typeof next === "object" ? next : theme;
    const root = document.documentElement;
    for (const [name, value] of Object.entries(theme.vars || {})) if (/^--[a-z-]+$/.test(name)) root.style.setProperty(name, String(value));
    root.dataset.theme = theme.mode === "light" ? "light" : "dark";
    root.style.colorScheme = root.dataset.theme;
    for (const fn of listeners.theme) safe(fn, theme);
  }
  function mount(html) {
    const template = document.createElement("template");
    template.innerHTML = String(html);
    const root = document.getElementById("octave-root");
    root.replaceChildren(template.content);
    // Un script inséré par innerHTML ne s'exécute pas : on le recrée, dans l'ordre du document.
    for (const old of root.querySelectorAll("script")) {
      const script = document.createElement("script");
      for (const attribute of old.attributes) script.setAttribute(attribute.name, attribute.value);
      script.textContent = old.textContent;
      old.replaceWith(script);
    }
  }
  // La page reçoit la hauteur du document. Un cadre épinglé, qui le demande à l'init, reçoit aussi la largeur que réclame
  // le contenu, mesurée la racine ramenée à zéro : un texte fluide n'y réclame que son mot le plus long, un bloc de largeur fixe
  // ou une rangée qui ne se replie pas, toute la sienne. Cette mesure ne dépend pas de la largeur du cadre : la page peut
  // l'élargir ou la réduire sans emballement. Un cadre du fil garde la seule mesure de hauteur.
  const root = document.getElementById("octave-root");
  let measureWidth = false, lastHeight = 0, lastWidth = 0, queued = false;
  const later = () => {
    if (queued || !measureWidth) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; measure(); });
  };
  // Un contenu qui s'élargit sans changer la hauteur du document n'alerte pas l'observateur de taille. Ce qui change
  // à l'intérieur d'un dessin SVG (les paquets animés d'un schéma, à chaque image) ne change pas la mise en page : ignoré.
  const inDrawing = node => { const element = node.nodeType === 1 ? node : node.parentElement; return Boolean(element && element.ownerSVGElement); };
  const changes = new MutationObserver(records => { if (records.some(record => !inDrawing(record.target))) later(); });
  const measure = () => {
    let width = 0;
    if (measureWidth) {
      const scroller = document.scrollingElement, left = scroller ? scroller.scrollLeft : 0;
      const value = root.style.getPropertyValue("width"), priority = root.style.getPropertyPriority("width");
      root.style.setProperty("width", "0px", "important");
      width = Math.ceil(root.scrollWidth);
      if (value) root.style.setProperty("width", value, priority);
      else root.style.removeProperty("width");
      if (scroller && scroller.scrollLeft !== left) scroller.scrollLeft = left;
      // La mesure a lu le document tel qu'il est : ses propres changements de style et ceux déjà en file n'en demandent pas d'autre.
      changes.takeRecords();
    }
    const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (height !== lastHeight || width !== lastWidth) {
      lastHeight = height;
      lastWidth = width;
      post(measureWidth ? { type: "height", value: height, width } : { type: "height", value: height });
    }
  };
  new ResizeObserver(measure).observe(document.documentElement);
  if (document.fonts) document.fonts.addEventListener("loadingdone", later);
  window.addEventListener("message", event => {
    if (event.source !== host) return;
    const message = event.data;
    if (!message || message.octave !== 1) return;
    if (message.type === "init" && !mounted) {
      mounted = true;
      data = message.data === undefined ? null : message.data;
      applyTheme(message.theme);
      if (message.measure === true) {
        measureWidth = true;
        changes.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
      }
      mount(message.html);
      measure();
    } else if (message.type === "data") {
      data = message.data === undefined ? null : message.data;
      for (const fn of listeners.data) safe(fn, data);
      later();
    } else if (message.type === "theme") applyTheme(message.theme);
    else if (message.type === "topic") {
      const fn = subscriptions.get(message.id);
      if (fn) safe(fn, message.value);
    }
  });
  post({ type: "ready" });
})();`;

export const WIDGET_FRAME_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Widget</title>
<style>
  ${FONTS}
  :root { --bg: #0B0B0A; --panel: #121211; --raised: #20201E; --line: #252523; --line-strong: #3A3A37; --text: #EDEDEA; --muted: #A5A59D;
    --faint: #82827B; --green: #4CC38A; --red: #FF8A77; --amber: #EFB06C;
    --sans: "Geist Variable", system-ui, -apple-system, sans-serif; --mono: "Geist Mono Variable", ui-monospace, monospace; }
  html, body { margin: 0; background: transparent; }
  body { color: var(--text); font: 14px/1.5 var(--sans); overflow-x: auto; }
  *, *::before, *::after { box-sizing: border-box; }
  code, pre { font-family: var(--mono); font-size: 12.5px; }
${KIT_CSS}
${VIEW_CSS}
  #octave-errors:empty { display: none; }
  #octave-errors { margin-top: 8px; padding: 6px 8px; border: 1px solid var(--red); border-radius: 6px; color: var(--red); font: 12px/1.4 var(--mono); white-space: pre-wrap; }
</style></head>
<body><div id="octave-root"></div><div id="octave-errors" role="alert"></div>
<script>${runtime}</script></body></html>
`;
