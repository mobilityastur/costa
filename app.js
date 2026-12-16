"use strict";

// Datos generados por la tarea programada del repo (rama "datos").
const ES_BROWSER = typeof document !== "undefined" && typeof location !== "undefined";
const URL_DATOS = ES_BROWSER && (location.hostname === "localhost" || location.hostname === "127.0.0.1")
  ? "data/estado.json"
  : "https://raw.githubusercontent.com/mobilityastur/costa/datos/estado.json";
const REFRESCO_MS = 5 * 60 * 1000;
const THROTTLE_VIS_MS = 2 * 60 * 1000;
const ESTACION_ZONA = { occidental: "9", central: "6", oriental: "5" }; // Navia, Gijón, Ribadesella
const LEAFLET_CSS = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css";
const LEAFLET_CSS_SRI = "sha512-h9FcoyWjHcOcmEVkxOfTLnmZFWIH0iZhZT1H2TbOq55xssQGEJHEaIm+PgoUaZbRvQTNTluNOEfb1ZRy6D3BOw==";
const LEAFLET_JS = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js";
const LEAFLET_JS_SRI = "sha512-puJW3E/qXDqYp9IfhAI54BJEaWIfloJ7JWs7OeD5i6ruC9JZL1gERT1wjtwXFlh7CjE7ZJ+/vcRZRkIYIb6p4g==";

const vista = ES_BROWSER ? document.getElementById("vista") : null;
const appEl = ES_BROWSER ? document.querySelector(".app") : null;
let estado = null;
let mapa = null;
let capaBase = null;
let capaRef = null;
let capaOsm = false;
let leafletPromesa = null;
let ultimoFetchMs = 0;
let cargandoRed = false;

let zona = leer("costa:zona") || "central";
let estacionMareas = leer("costa:estacion") || "6";
let estacionInicio = null;
let favs = leerJson("costa:favs", []);
let modo = leer("costa:modo") || "bano";
if (!["bano", "surf", "pesca"].includes(modo)) modo = "bano";
let camFiltro = { q: "", zona: "todas", tipo: "todos" };

function leer(k) { try { return typeof localStorage !== "undefined" ? localStorage.getItem(k) : null; } catch (e) { return null; } }
function guardar(k, v) { try { if (typeof localStorage !== "undefined") localStorage.setItem(k, v); } catch (e) { /* sin almacenamiento */ } }
function leerJson(k, def) { try { const v = JSON.parse(leer(k) || "null"); return v ?? def; } catch (e) { return def; } }

// ---------- utilidades ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (v, d = 1) => (v == null || Number.isNaN(v) ? "–" : Number(v).toLocaleString("es-ES", { minimumFractionDigits: d, maximumFractionDigits: d }));
const hhmm = (d) => d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Madrid" });
const diaClave = (d) => d.toLocaleDateString("sv-SE", { timeZone: "Europe/Madrid" });
const RUMBOS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSO", "SO", "OSO", "O", "ONO", "NO", "NNO"];
const rumbo = (g) => (g == null ? "" : RUMBOS[Math.round(((g % 360) + 360) % 360 / 22.5) % 16]);
const nivelOla = (h) => (h == null ? 0 : h >= 2.5 ? 2 : h >= 1 ? 1 : 0);
const valSerie = (v, i = 0) => (Array.isArray(v) ? (v[i] ?? v[0]) : v);

function indiceAhora(serie, ahoraMs = Date.now()) {
  if (!serie?.t0) return 0;
  const pasoMs = (serie.paso || 3) * 3600000;
  const len = (serie.wave_height || serie.temperature_2m || []).length;
  if (len <= 1) return 0;
  const idx = Math.round((ahoraMs - new Date(serie.t0).getTime()) / pasoMs);
  return Math.max(0, Math.min(len - 1, idx));
}

const ICO = {
  aviso: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12c2-2 4-2 6 0s4 2 6 0 4-2 6 0M2 17c2-2 4-2 6 0s4 2 6 0 4-2 6 0M12 3v5"/></svg>',
  atras: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6"/></svg>',
  fuera: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6M20 4 10 14M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg>',
  cam: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="7" width="13" height="10" rx="2"/><path d="m16 11 5-3v8l-5-3"/></svg>',
  estrella: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z"/></svg>',
  refrescar: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6"/></svg>',
  sol: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
  luna: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
  alerta: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4M12 17h.01"/></svg>',
  coche: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 17h14v-5l-2-5H7l-2 5v5z"/><circle cx="7.5" cy="17.5" r="1.5"/><circle cx="16.5" cy="17.5" r="1.5"/></svg>',
};
const CIELO = {
  0: "Despejado", 1: "Poco nuboso", 2: "Nubes y claros", 3: "Cubierto", 45: "Niebla", 48: "Niebla",
  51: "Llovizna", 53: "Llovizna", 55: "Llovizna", 56: "Llovizna helada", 57: "Llovizna helada",
  61: "Lluvia débil", 63: "Lluvia", 65: "Lluvia fuerte", 66: "Lluvia helada", 67: "Lluvia helada",
  71: "Nieve", 73: "Nieve", 75: "Nieve fuerte", 77: "Nieve", 80: "Chubascos", 81: "Chubascos",
  82: "Chubascos fuertes", 85: "Chubascos de nieve", 86: "Chubascos de nieve",
  95: "Tormenta", 96: "Tormenta con granizo", 99: "Tormenta con granizo",
};
const uvTexto = (u) => (u == null ? "" : u < 3 ? "bajo" : u < 6 ? "moderado" : u < 8 ? "alto" : u < 11 ? "muy alto" : "extremo");

function hace(isoStr) {
  if (!isoStr) return "—";
  const min = Math.round((Date.now() - new Date(isoStr)) / 60000);
  if (min < 1) return "ahora mismo";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 24 ? `hace ${h} h` : `hace ${Math.round(h / 24)} días`;
}
function fmtFecha(isoStr) {
  const d = new Date(isoStr), hoy = new Date(), man = new Date(Date.now() + 86400000);
  const dia = diaClave(d) === diaClave(hoy) ? "hoy" : diaClave(d) === diaClave(man) ? "mañana"
    : d.toLocaleDateString("es-ES", { weekday: "short", day: "numeric", timeZone: "Europe/Madrid" });
  return `${dia} a las ${hhmm(d)}`;
}
function nombreDia(d, corto = false) {
  const k = diaClave(d);
  if (k === diaClave(new Date())) return "Hoy";
  if (k === diaClave(new Date(Date.now() + 86400000))) return "Mañana";
  const s = d.toLocaleDateString("es-ES", { weekday: corto ? "short" : "long", timeZone: "Europe/Madrid" });
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------- cálculos de surf y pesca ----------
function coeficienteMarea(est, dia = new Date()) {
  if (!est?.extremos?.length) return null;
  const t0 = inicioDia(dia), t1 = t0 + 86400000;
  let lista = est.extremos.filter((e) => { const t = new Date(e.t).getTime(); return t >= t0 && t < t1; });
  if (lista.length < 2) lista = est.extremos.filter((e) => { const t = new Date(e.t).getTime(); return t >= t0 - 21600000 && t < t1 + 21600000; });
  const pleas = lista.filter((e) => e.tipo === "pleamar").map((e) => e.h);
  const bajas = lista.filter((e) => e.tipo === "bajamar").map((e) => e.h);
  if (!pleas.length || !bajas.length) return null;
  const amp = Math.max(...pleas) - Math.min(...bajas);
  const coef = Math.min(120, Math.max(20, Math.round((amp / (est.amp100 || 3.9)) * 100)));
  const tag = coef >= 95 ? "Marea muy viva" : coef >= 75 ? "Marea viva" : coef >= 50 ? "Marea media" : "Marea muerta";
  return { coef, tag, amp };
}

function faseLunar(fecha = new Date()) {
  const EPOCH = Date.UTC(2000, 0, 6, 18, 14, 0);
  const CICLO = 29.53058867;
  const f = ((((fecha.getTime() - EPOCH) / 86400000) / CICLO) % 1 + 1) % 1;
  const ilum = Math.round(((1 - Math.cos(2 * Math.PI * f)) / 2) * 100);
  const idx = Math.floor((f + 0.0625) * 8) % 8;
  const nombres = ["Luna nueva", "Creciente", "Cuarto creciente", "Gibosa creciente", "Luna llena", "Gibosa menguante", "Cuarto menguante", "Menguante"];
  const iconos = ["🌑", "🌒", "🌓", "🌔", "🌕", "🌖", "🌗", "🌘"];
  return { nombre: nombres[idx], iluminacion: ilum, icono: iconos[idx] };
}

function vientoRelativo(vientoDir, vientoVel, orientacion) {
  if (orientacion == null || vientoDir == null || vientoVel == null) return null;
  if (vientoVel < 8) return { tipo: "Glassy", clase: "bueno" };
  const diff = Math.abs(((vientoDir - orientacion + 540) % 360) - 180);
  if (diff >= 135) return { tipo: "Offshore", clase: "bueno" };
  if (diff >= 105) return { tipo: "Cross-off", clase: "bueno" };
  if (diff >= 65) return { tipo: "Cross", clase: "medio" };
  return { tipo: "Onshore", clase: "malo" };
}

function potenciaOla(h, t) {
  if (h == null || t == null) return null;
  const kw = Math.round(0.49 * h * h * t);
  const tag = kw < 5 ? "Muy suave" : kw < 15 ? "Suave" : kw < 40 ? "Media" : kw < 90 ? "Potente" : "Muy potente";
  return { kw, tag };
}

function estadoMareaActual(est, ahoraMs = Date.now()) {
  const ext = est?.extremos;
  if (!ext?.length) return null;
  for (let i = 0; i < ext.length - 1; i++) {
    const a = ext[i], b = ext[i + 1];
    const ta = new Date(a.t).getTime(), tb = new Date(b.t).getTime();
    if (ahoraMs >= ta && ahoraMs <= tb) {
      const f = (ahoraMs - ta) / (tb - ta);
      const h = a.h + (b.h - a.h) * (1 - Math.cos(Math.PI * f)) / 2;
      const lo = Math.min(a.h, b.h), hi = Math.max(a.h, b.h);
      const frac = hi > lo ? (h - lo) / (hi - lo) : 0.5;
      const sube = b.tipo === "pleamar";
      const fase = frac < 0.25 ? "Baja" : frac >= 0.75 ? "Alta" : (sube ? "Media subiendo" : "Media bajando");
      return { fase, sube, frac, siguiente: b };
    }
  }
  return null;
}

function encajeMarea(faseStr, mareaOptima) {
  if (!faseStr) return null;
  if (!mareaOptima || mareaOptima === "todas") return { texto: "Cualquier marea", clase: "bueno" };
  const tokens = mareaOptima.toLowerCase().split("/");
  const fLow = faseStr.toLowerCase();
  if (fLow.startsWith(tokens[0])) return { texto: "Óptima ahora", clase: "bueno" };
  if (tokens[1] && fLow.startsWith(tokens[1])) return { texto: "Buena ahora", clase: "bueno" };
  return { texto: `Mejor ${mareaOptima}`, clase: "medio" };
}

function tendenciaPresion(delta) {
  if (delta == null) return "";
  if (delta >= 1.5) return "Subiendo ↑";
  if (delta <= -1.5) return "Bajando ↓";
  return "Estable →";
}

function peligroPedrero(a) {
  const per = a.swellPer ?? a.olaPer;
  return (a.ola != null && a.ola >= 2.5) || (a.ola != null && a.ola >= 1.8 && per != null && per >= 12);
}

// ---------- tema y favoritos ----------
const temaActual = () => (ES_BROWSER && document.documentElement.dataset.theme === "light" ? "light" : "dark");
function aplicarTema(tema) {
  if (!ES_BROWSER) return;
  if (tema === "light") document.documentElement.dataset.theme = "light";
  else delete document.documentElement.dataset.theme;
  guardar("costa:tema", tema);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = tema === "light" ? "#F2F6F9" : "#0C1822";
  const btn = document.getElementById("btn-tema");
  if (btn) {
    btn.innerHTML = tema === "light" ? ICO.luna : ICO.sol;
    const lbl = tema === "light" ? "Cambiar a modo oscuro" : "Cambiar a modo claro";
    btn.setAttribute("aria-label", lbl);
    btn.title = lbl;
  }
  if (mapa && !capaOsm) actualizarCapasMapa();
}

const esFav = (id) => favs.includes(id);
function toggleFav(id) {
  favs = esFav(id) ? favs.filter((x) => x !== id) : [...favs, id];
  guardar("costa:favs", JSON.stringify(favs));
  pintar();
}

// ---------- mareas ----------
function alturaEn(extremos, t) {
  for (let i = 0; i < extremos.length - 1; i++) {
    const a = extremos[i], b = extremos[i + 1];
    const ta = new Date(a.t).getTime(), tb = new Date(b.t).getTime();
    if (t >= ta && t <= tb) {
      const f = (t - ta) / (tb - ta);
      return { h: a.h + (b.h - a.h) * (1 - Math.cos(Math.PI * f)) / 2, sube: b.tipo === "pleamar", siguiente: b };
    }
  }
  return null;
}
function inicioDia(d = new Date()) {
  const k = diaClave(d);
  for (const off of [-1, -2, 0]) {
    const c = new Date(`${k}T00:00:00Z`).getTime() - off * 3600000;
    if (diaClave(new Date(c)) === k && diaClave(new Date(c - 60000)) !== k) return c;
  }
  return new Date(`${k}T00:00:00+01:00`).getTime();
}
function graficoMarea(est, dia = new Date(), conAhora = true) {
  const ext = est.extremos, W = 330, top = 18, bot = 108, max = 5;
  const t0 = inicioDia(dia), t1 = t0 + 86400000;
  const y = (h) => bot - (Math.max(0, h) / max) * (bot - top), x = (t) => ((t - t0) / (t1 - t0)) * W;
  const pts = [], hits = [];
  for (let t = t0; t <= t1; t += 900000) {
    const r = alturaEn(ext, t);
    if (r) {
      pts.push(`${x(t).toFixed(1)},${y(r.h).toFixed(1)}`);
      hits.push({ t, h: r.h, sube: r.sube, px: x(t) });
    }
  }
  if (pts.length < 2) return '<p class="nota">Sin predicción de marea para este día.</p>';
  const linea = "M" + pts.join(" L");
  const area = `${linea} L${pts[pts.length - 1].split(",")[0]},${bot} L${pts[0].split(",")[0]},${bot} Z`;
  const delDia = ext.filter((e) => { const t = new Date(e.t).getTime(); return t >= t0 && t < t1; });
  let marcas = "";
  for (const e of delDia) {
    const px = x(new Date(e.t).getTime()), py = y(e.h), alta = e.tipo === "pleamar";
    const tx = Math.min(Math.max(px - 15, 0), W - 32);
    marcas += `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.5" fill="${alta ? "var(--agua-linea)" : "var(--baja-txt)"}"></circle>
      <text x="${tx.toFixed(1)}" y="${alta ? py - 7 : py + 15}" font-size="11" fill="${alta ? "var(--agua)" : "var(--baja-txt)"}">${hhmm(new Date(e.t))}</text>`;
  }
  let ahora = "";
  const tn = Date.now();
  if (conAhora && tn >= t0 && tn <= t1) {
    const r = alturaEn(ext, tn);
    if (r) {
      ahora = `<line x1="${x(tn).toFixed(1)}" y1="6" x2="${x(tn).toFixed(1)}" y2="${bot}" stroke="var(--ahora-punto)" stroke-width="1.5" stroke-dasharray="3 3"></line>
      <circle cx="${x(tn).toFixed(1)}" cy="${y(r.h).toFixed(1)}" r="6" fill="var(--ahora-punto)" stroke="var(--fondo)" stroke-width="2.5"></circle>`;
    }
  }
  const rejilla = [6, 12, 18].map((h) => `<line x1="${W * h / 24}" y1="${top}" x2="${W * h / 24}" y2="${bot}" stroke="var(--rejilla)"></line>`).join("");
  const ejes = [0, 6, 12, 18].map((h) => `<text x="${h ? W * h / 24 - 8 : 0}" y="126" font-size="11" fill="var(--suave)">${h} h</text>`).join("");
  const stepHit = Math.max(1, Math.floor(hits.length / 24));
  const hitW = W / Math.ceil(hits.length / stepHit);
  const hitRects = hits.filter((_, i) => i % stepHit === 0).map((p) => {
    const lbl = `${hhmm(new Date(p.t))} · ${num(p.h, 2)}\u00A0m · ${p.sube ? "subiendo" : "bajando"}`;
    return `<rect class="grafico-hit" x="${Math.max(0, p.px - hitW / 2).toFixed(1)}" y="0" width="${hitW.toFixed(1)}" height="${bot}" fill="transparent" data-marea-tip="${esc(lbl)}" tabindex="0" role="button" aria-label="${esc(lbl)}"></rect>`;
  }).join("");
  const desc = delDia.map((e) => `${e.tipo} a las ${hhmm(new Date(e.t))}`).join(", ");
  return `<div class="grafico-env"><svg class="grafico" viewBox="0 0 ${W} 130" role="img" aria-label="Curva de marea: ${esc(desc)}" font-family="Barlow, sans-serif">
    <line x1="0" y1="${bot}" x2="${W}" y2="${bot}" stroke="var(--eje)"></line>${rejilla}
    <path d="${area}" fill="var(--agua-linea)" fill-opacity="0.18"></path>
    <path d="${linea}" fill="none" stroke="var(--agua-linea)" stroke-width="2.5" stroke-linejoin="round"></path>
    ${marcas}${ahora}${ejes}${hitRects}</svg>
    <div class="grafico-tip" data-marea-out><span>Toca la curva para ver la altura por hora</span></div></div>`;
}
function extremosHoy(est) {
  const t0 = inicioDia(), t1 = t0 + 86400000, tn = Date.now();
  const lista = est.extremos.filter((e) => { const t = new Date(e.t).getTime(); return t >= t0 && t < t1; });
  const prox = est.extremos.find((e) => new Date(e.t).getTime() > tn);
  return `<div class="extremos">${lista.map((e) => `<div class="${e.tipo === "pleamar" ? "" : "baja"} ${prox && e.t === prox.t ? "proximo" : ""}">
    <span>${e.tipo === "pleamar" ? "Pleamar" : "Bajamar"}</span><strong>${hhmm(new Date(e.t))}</strong><em>${num(e.h, 2)}\u00A0m</em></div>`).join("")}</div>`;
}
function resumenMarea(est) {
  const r = alturaEn(est.extremos, Date.now());
  if (!r) return { titulo: "Sin datos", detalle: "" };
  const s = r.siguiente, mins = Math.round((new Date(s.t) - Date.now()) / 60000);
  const falta = mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`;
  return {
    titulo: `${r.sube ? "Subiendo" : "Bajando"} · ${num(r.h)}\u00A0m`,
    detalle: `${s.tipo === "pleamar" ? "Pleamar" : "Bajamar"} a las ${hhmm(new Date(s.t))} (${num(s.h, 2)}\u00A0m), dentro de ${falta}`,
  };
}

// ---------- oleaje ----------
function graficoOleaje(mar, tiempo) {
  const alt = mar.wave_height || [], dir = mar.wave_direction || [], per = mar.wave_period || [], paso = mar.paso || 3;
  const validos = alt.filter((v) => v != null);
  const t0 = new Date(mar.t0).getTime(), W = 330, A = W - 34, base = 96, H = 82, n = alt.length;
  if (!n || !validos.length) return '<p class="nota">Sin previsión de oleaje.</p>';
  const maxv = Math.max(1, ...validos);
  const minv = Math.min(...validos);
  const step = maxv > 3 ? 1 : 0.5, tope = Math.ceil((maxv * 1.05) / step) * step;
  const y = (h) => base - (h / tope) * H;
  const ancho = A / n;
  let escala = "";
  for (let v = step; v <= tope + 1e-9; v += step) {
    const yy = y(v).toFixed(1);
    const es1m = Math.abs(v - 1) < 1e-9;
    escala += `<line x1="0" y1="${yy}" x2="${A}" y2="${yy}" stroke="${es1m ? "var(--ambar)" : "var(--eje)"}" stroke-opacity="${es1m ? "0.45" : "1"}" stroke-dasharray="${Math.abs(v - Math.round(v)) < 1e-9 ? "4 3" : "1 4"}"></line>
      <text x="${A + 5}" y="${(Number(yy) + 3.5).toFixed(1)}" font-size="10.5" fill="${es1m ? "var(--ambar)" : "var(--suave)"}"${es1m ? ' font-weight="600"' : ""}>${es1m ? "1 m" : num(v, step < 1 ? 1 : 0)}</text>`;
  }
  escala += `<text x="${A + 5}" y="${base + 3.5}" font-size="10.5" fill="var(--suave)">0</text>`;
  let barras = "", flechas = "", dias = "", separadores = "", hits = "";
  const vVel = tiempo?.wind_speed_10m || [], vDir = tiempo?.wind_direction_10m || [];
  alt.forEach((h, i) => {
    if (h == null) return;
    const alto = base - y(h), col = ["var(--agua-linea)", "var(--ambar)", "var(--coral)"][nivelOla(h)];
    barras += `<rect x="${(i * ancho + 1.5).toFixed(1)}" y="${y(h).toFixed(1)}" width="${Math.max(1, ancho - 3).toFixed(1)}" height="${alto.toFixed(1)}" rx="2" fill="${col}"><title>${num(h)} m</title></rect>`;
    if (i % 2 === 0 && dir[i] != null) {
      flechas += `<g transform="translate(${(i * ancho + ancho).toFixed(1)} 112) rotate(${dir[i] % 360})"><path d="M0 -6 L0 6 M-3 3 L0 6 L3 3"></path></g>`;
    }
    const d = new Date(t0 + i * paso * 3600000);
    const vTxt = vVel[i] != null ? ` · viento ${rumbo(vDir[i])} ${num(vVel[i], 0)}\u00A0km/h` : "";
    const tip = `${nombreDia(d, true)} ${hhmm(d)} · ${num(h)}\u00A0m · ${num(per[i], 0)}\u00A0s ${rumbo(dir[i])}${vTxt}`;
    hits += `<rect class="grafico-hit" x="${(i * ancho).toFixed(1)}" y="0" width="${ancho.toFixed(1)}" height="${base}" fill="transparent" data-oleaje-tip="${esc(tip)}" tabindex="0" role="button" aria-label="${esc(tip)}"></rect>`;
  });
  let prev = null;
  for (let i = 0; i < n; i++) {
    const d = new Date(t0 + i * paso * 3600000), k = diaClave(d);
    if (k !== prev) {
      if (prev) separadores += `<line x1="${(i * ancho).toFixed(1)}" y1="${base - H}" x2="${(i * ancho).toFixed(1)}" y2="${base + 4}" stroke="var(--eje)"></line>`;
      dias += `<text x="${(i * ancho + 3).toFixed(1)}" y="140" font-size="12" fill="var(--claro)">${esc(nombreDia(d, true))}</text>`;
      prev = k;
    }
  }
  return `<div class="grafico-env"><svg class="grafico" viewBox="0 0 ${W} 146" role="img" aria-label="Altura de ola cada ${paso} horas durante 3 días, entre ${num(minv)} y ${num(maxv)} metros" font-family="Barlow, sans-serif">
    ${escala}<line x1="0" y1="${base}" x2="${A}" y2="${base}" stroke="var(--eje-fuerte)"></line>
    ${separadores}${barras}
    <g stroke="var(--claro)" stroke-width="1.6" fill="none" stroke-linecap="round">${flechas}</g>${dias}${hits}</svg>
    <div class="grafico-tip" data-oleaje-out><span>Toca una barra para ver hora, periodo y viento</span></div></div>`;
}
function resumenOleaje(mar) {
  const per = mar.wave_period || [], fondoP = mar.swell_wave_period || [], fondoD = mar.swell_wave_direction || [], alt = mar.wave_height || [];
  const validos = alt.filter((v) => v != null);
  const imax = validos.length ? alt.indexOf(Math.max(...validos)) : -1;
  const partes = [];
  if (imax >= 0) {
    const d = new Date(new Date(mar.t0).getTime() + imax * (mar.paso || 3) * 3600000);
    partes.push(`Máximo de ${num(alt[imax])}\u00A0m ${nombreDia(d).toLowerCase() === "hoy" ? "hoy" : nombreDia(d).toLowerCase()} hacia las ${hhmm(d)}.`);
  }
  const ifondo = fondoP.findIndex((p) => p != null && p >= 10);
  if (ifondo >= 0) {
    const d = new Date(new Date(mar.t0).getTime() + ifondo * (mar.paso || 3) * 3600000);
    partes.push(`Mar de fondo del ${rumbo(fondoD[ifondo])} con periodo de ${num(fondoP[ifondo], 0)}\u00A0s desde ${fmtFecha(d.toISOString()).replace(" a las", ",")}.`);
  } else if (per[0] != null) {
    partes.push(`Periodo de ${num(per[0], 0)}\u00A0s ahora.`);
  }
  return partes.join(" ");
}

function enlazarGraficos() {
  vista.querySelectorAll("[data-marea-tip]").forEach((el) => {
    const out = el.closest(".grafico-env")?.querySelector("[data-marea-out]");
    if (!out) return;
    const poner = () => { out.innerHTML = `<strong>${esc(el.dataset.mareaTip)}</strong>`; };
    el.addEventListener("pointerenter", poner);
    el.addEventListener("click", poner);
    el.addEventListener("focus", poner);
  });
  vista.querySelectorAll("[data-oleaje-tip]").forEach((el) => {
    const out = el.closest(".grafico-env")?.querySelector("[data-oleaje-out]");
    if (!out) return;
    const poner = () => { out.innerHTML = `<strong>${esc(el.dataset.oleajeTip)}</strong>`; };
    el.addEventListener("pointerenter", poner);
    el.addEventListener("click", poner);
    el.addEventListener("focus", poner);
  });
}

// ---------- carga y Leaflet diferido ----------
function cargarLeaflet() {
  if (window.L) return Promise.resolve();
  if (leafletPromesa) return leafletPromesa;
  leafletPromesa = new Promise((resolve, reject) => {
    if (!document.querySelector(`link[href="${LEAFLET_CSS}"]`)) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = LEAFLET_CSS;
      link.integrity = LEAFLET_CSS_SRI;
      link.crossOrigin = "anonymous";
      document.head.appendChild(link);
    }
    const sc = document.createElement("script");
    sc.src = LEAFLET_JS;
    sc.integrity = LEAFLET_JS_SRI;
    sc.crossOrigin = "anonymous";
    sc.onload = () => resolve();
    sc.onerror = () => { leafletPromesa = null; reject(new Error("Leaflet")); };
    document.head.appendChild(sc);
  });
  return leafletPromesa;
}

async function cargar(manual = false) {
  if (cargandoRed && !manual) return;
  cargandoRed = true;
  const btn = document.getElementById("btn-refrescar");
  if (btn && manual) btn.classList.add("girando");
  try {
    const cubo = manual ? Date.now() : Math.floor(Date.now() / REFRESCO_MS);
    const opts = manual ? { cache: "no-cache" } : {};
    const r = await fetch(`${URL_DATOS}?t=${cubo}`, opts);
    if (!r.ok) throw new Error(r.status);
    estado = await r.json();
    ultimoFetchMs = Date.now();
    guardar("costa:ultimo", JSON.stringify(estado));
  } catch (e) {
    if (!estado) estado = leerJson("costa:ultimo", null);
    if (!estado) {
      if (vista) vista.innerHTML = '<p class="vacio">No se han podido cargar los datos. Comprueba la conexión y vuelve a intentarlo.</p>';
      return;
    }
  } finally {
    cargandoRed = false;
    const btnNow = document.getElementById("btn-refrescar");
    if (btnNow) btnNow.classList.remove("girando");
  }
  pintar();
}

// ---------- piezas comunes ----------
function cabecera(titulo, extra = "", sub = "", accionDer = "") {
  const viejo = !estado.actualizado || Date.now() - new Date(estado.actualizado) > 90 * 60000;
  const nombresF = { mareas: "mareas", mar: "oleaje", tiempo: "tiempo", avisos: "avisos" };
  const fallos = Object.entries(estado.fuentes || {}).filter(([k, f]) =>
    nombresF[k] && f && !f.ok && !(k === "avisos" && /AEMET_API_KEY/.test(f.error || ""))
    && (!f.hora || Date.now() - new Date(f.hora) > 90 * 60000));
  const chip = viejo ? '<span class="chip-estado">Datos antiguos</span>'
    : fallos.length ? `<span class="chip-estado">Sin datos recientes de ${esc(fallos.map(([k]) => nombresF[k]).join(", "))}</span>` : "";
  const tema = temaActual();
  const lblTema = tema === "light" ? "Cambiar a modo oscuro" : "Cambiar a modo claro";
  return `<header class="cabecera">
    <div class="fila">
      <span class="marca">mobilityastur · Costa</span>
      <div class="acciones-cab">
        ${chip}
        <button type="button" class="btn-ico${cargandoRed ? " girando" : ""}" id="btn-refrescar" aria-label="Actualizar datos" title="Actualizar ahora">${ICO.refrescar}</button>
        <button type="button" class="btn-ico" id="btn-tema" aria-label="${lblTema}" title="${lblTema}">${tema === "light" ? ICO.luna : ICO.sol}</button>
      </div>
    </div>
    ${extra}
    <div class="cab-lugar"><h1 class="${titulo.length > 18 ? "medio" : ""}">${esc(titulo)}</h1>${accionDer}</div>
    ${sub ? `<span class="hora">${sub}</span>` : ""}
    <span class="hora">Actualizado ${hace(estado.actualizado)} · IHM, AEMET y Open-Meteo</span>
  </header>`;
}
function bloqueModos() {
  const ops = [["bano", "Baño"], ["surf", "Surf"], ["pesca", "Pesca"]];
  return `<nav class="segmento modo-seg" aria-label="Modo de lectura">${ops.map(([id, nom]) =>
    `<button type="button" data-modo="${id}" aria-pressed="${id === modo}">${nom}</button>`).join("")}</nav>`;
}
function enlazarModos() {
  vista.querySelectorAll("[data-modo]").forEach((b) => b.addEventListener("click", () => {
    modo = b.dataset.modo;
    guardar("costa:modo", modo);
    pintar();
  }));
}
function avisosLugar(l) {
  if (Array.isArray(l.avisoIds) && Array.isArray(estado.avisos)) {
    const mapaAv = new Map(estado.avisos.map((a) => [a.id, a]));
    return l.avisoIds.map((id) => mapaAv.get(id)).filter(Boolean);
  }
  return l.avisos || [];
}
function accesosLugar(l) {
  if (!Array.isArray(l.accesoIds) || !Array.isArray(estado.accesos)) return [];
  const mapaAc = new Map(estado.accesos.map((a) => [a.id, a]));
  return l.accesoIds.map((ref) => {
    const id = typeof ref === "string" ? ref : ref.id;
    const item = mapaAc.get(id);
    if (!item) return null;
    return typeof ref === "object" && ref.km != null ? { ...item, km: ref.km } : item;
  }).filter(Boolean);
}
function badgeBandera(b) {
  if (!b) return "";
  const color = typeof b === "string" ? b.toLowerCase() : (b.color || "").toLowerCase();
  if (!color) return "";
  const textos = { verde: "Bandera verde", amarilla: "Bandera amarilla", roja: "Bandera roja", medusas: "Medusas" };
  const txt = (typeof b === "object" && b.texto) ? b.texto : (textos[color] || `Bandera ${color}`);
  const cls = ["verde", "amarilla", "roja", "medusas"].includes(color) ? color : "amarilla";
  return `<span class="bandera ${cls}">${esc(txt)}</span>`;
}
function bloqueAvisos(avisos, max = 2, detalle = false) {
  return avisos.slice(0, max).map((a) => `<section class="aviso ${esc(a.nivel)} ${a.ahora ? "" : "previsto"}">${ICO.aviso}
    <div><strong>${a.ahora ? "" : "Previsto: "}Aviso ${esc(a.nivel)} por ${esc((a.fenomeno || "").toLowerCase())}</strong>
    <span>${esc(a.zonaNombre)}, ${a.ahora ? "hasta " + fmtFecha(a.fin) : fmtFecha(a.inicio) + " → " + fmtFecha(a.fin)}.${detalle && a.texto ? " " + esc(a.texto) : ""}</span></div></section>`).join("");
}
function bloqueAccesos(lista, max = 2) {
  if (!lista.length) return "";
  return lista.slice(0, max).map((a) => {
    const grave = a.nivel >= 2 || a.categoria === "corte" || a.categoria === "accidente";
    const dist = a.km != null ? ` · a ${num(a.km)}\u00A0km` : "";
    const tit = [a.via, a.titulo].filter(Boolean).join(" · ");
    return `<section class="aviso acceso ${grave ? "grave" : ""}">${ICO.coche}
      <div><strong>Incidencia en accesos${tit ? `: ${esc(tit)}` : ""}${dist}</strong>
      <span>${esc(a.detalle || "")}</span>
      <br><a class="aviso-link" href="https://mobilityastur.github.io/carretera/" target="_blank" rel="noopener">Ver tráfico en Carretera ↗</a></div></section>`;
  }).join("");
}
function bloqueSeguridad() {
  return `<section class="tarjeta lisa"><div class="cab"><h2>Seguridad y consulta oficial</h2><small>enlaces externos</small></div>
    <div class="seguridad-lista">
      <a class="boton sec" href="https://medusapp.net/" target="_blank" rel="noopener"><span>Medusas y carabela portuguesa<small>Mapa ciudadano de avistamientos en MedusApp</small></span>${ICO.fuera}</a>
      <a class="boton sec" href="https://portus.puertos.es/" target="_blank" rel="noopener"><span>Boyas reales en tiempo real (Portus)<small>Puertos del Estado · Cabo Peñas y Gijón</small></span>${ICO.fuera}</a>
      <a class="boton sec" href="https://www.112asturias.es/estado-playas" target="_blank" rel="noopener"><span>Banderas y salvamento en temporada<small>112 Asturias / SEPA (campaña de verano)</small></span>${ICO.fuera}</a>
    </div>
    <div class="emergencias-row">
      <a href="tel:112">Emergencias 112</a>
      <a href="tel:900202202">Salvamento Marítimo</a>
    </div></section>`;
}
const estacion = (id) => estado.mareas?.[id];
function ahoraMar(l, ahoraMs = Date.now()) {
  const im = indiceAhora(l.mar, ahoraMs);
  const it = indiceAhora(l.tiempo, ahoraMs);
  return {
    ola: valSerie(l.mar?.wave_height, im),
    olaDir: valSerie(l.mar?.wave_direction, im),
    olaPer: valSerie(l.mar?.wave_period, im),
    swell: valSerie(l.mar?.swell_wave_height, im),
    swellDir: valSerie(l.mar?.swell_wave_direction, im),
    swellPer: valSerie(l.mar?.swell_wave_peak_period, im) ?? valSerie(l.mar?.swell_wave_period, im),
    windWave: valSerie(l.mar?.wind_wave_height, im),
    windWavePer: valSerie(l.mar?.wind_wave_period, im),
    agua: valSerie(l.mar?.sea_surface_temperature, im),
    aire: valSerie(l.tiempo?.temperature_2m, it),
    sens: valSerie(l.tiempo?.apparent_temperature, it),
    viento: valSerie(l.tiempo?.wind_speed_10m, it),
    vientoDir: valSerie(l.tiempo?.wind_direction_10m, it),
    racha: valSerie(l.tiempo?.wind_gusts_10m, it),
    cielo: valSerie(l.tiempo?.weather_code, it),
    uv: valSerie(l.tiempo?.uv_index, it),
    presion: valSerie(l.tiempo?.pressure_msl, it),
    presionCambio: l.tiempo?.presionCambio3h,
    nubes: valSerie(l.tiempo?.cloud_cover, it),
  };
}
function pie() {
  return `<p class="fuentes">Mareas: <a href="https://armada.defensa.gob.es/ihm/" target="_blank" rel="noopener">Instituto Hidrográfico de la Marina</a> (horas y alturas oficiales; la curva entre ellas es aproximada) ·
    Avisos y playas: <a href="https://www.aemet.es/" target="_blank" rel="noopener">AEMET</a> ·
    Accesos: <a href="https://mobilityastur.github.io/carretera/" target="_blank" rel="noopener">Carretera (DGT)</a> ·
    Oleaje y tiempo: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a> (modelos de Météo-France, DWD y ECMWF). El oleaje es un modelo de 5–9 km: orientativo para cada tramo de costa, no para una playa concreta. No sirve para navegar.</p>`;
}

function tarjetaLugar(l) {
  const a = ahoraMar(l);
  const nom = l.nombre.replace(/^(Playa de |Puerto de )/, "");
  const cams = l.webcams || [];
  const fav = esFav(l.id);
  const est = estacion(l.marea);

  let badges = badgeBandera(l.bandera);
  let partes = [l.municipio];
  if (modo === "surf") {
    const vr = vientoRelativo(a.vientoDir, a.viento, l.orientacion);
    if (vr) badges += `<span class="etq-modo ${vr.clase}">${vr.tipo}</span>`;
    if (a.swellPer != null || a.olaPer != null) partes.push(`${num(a.swellPer ?? a.olaPer, 0)}\u00A0s`);
    if (a.swellDir != null || a.olaDir != null) partes.push(`mar ${rumbo(a.swellDir ?? a.olaDir)}`);
    if (a.viento != null) partes.push(`viento ${rumbo(a.vientoDir)} ${num(a.viento, 0)}`);
  } else if (modo === "pesca") {
    const coef = coeficienteMarea(est);
    if (coef) badges += `<span class="etq-modo neutro">Coef.\u00A0${coef.coef}</span>`;
    if (peligroPedrero(a)) badges += `<span class="etq-modo malo">⚠ Pedrero</span>`;
    if (a.olaPer != null) partes.push(`${num(a.olaPer, 0)}\u00A0s`);
    if (a.presion != null) partes.push(`${num(a.presion, 0)}\u00A0hPa ${tendenciaPresion(a.presionCambio)}`.trim());
  } else {
    if (a.agua != null) partes.push(`${num(a.agua, 0)}\u00A0°C`);
    if (a.viento != null) partes.push(`${rumbo(a.vientoDir)} ${num(a.viento, 0)}\u00A0km/h`);
  }

  return `<div class="lugar-fila">
    <a class="lugar-main" href="#/lugar/${esc(l.id)}">
      <div class="ola n${nivelOla(a.ola)}"><strong>${num(a.ola)}</strong><span>m</span></div>
      <div class="lugar-cuerpo">
        <div class="lugar-tit"><strong class="nom">${esc(nom)}</strong><span class="etq-tipo">${l.tipo === "puerto" ? "Puerto" : "Playa"}</span>${badges}</div>
        <div class="lugar-sub">${partes.filter(Boolean).map((p) => `<span>${esc(p)}</span>`).join('<span class="sep">·</span>')}</div>
      </div>
    </a>
    <div class="lugar-acciones">
      ${cams.length ? `<a class="btn-mini btn-cam" href="${esc(cams[0].url)}" target="_blank" rel="noopener" aria-label="Webcam de ${esc(l.nombre)}" title="Abrir webcam">${ICO.cam}</a>` : ""}
      <button type="button" class="btn-mini btn-fav" data-fav="${esc(l.id)}" aria-pressed="${fav}" aria-label="${fav ? "Quitar de favoritos" : "Añadir a favoritos"}" title="Favorito">${ICO.estrella}</button>
    </div>
  </div>`;
}

// ---------- vistas ----------
function vistaInicio() {
  const lugares = estado.lugares.filter((l) => l.zona === zona);
  const ids = [...new Set(lugares.map((l) => l.marea))];
  if (!estacionInicio || !ids.includes(estacionInicio)) estacionInicio = ids.includes(ESTACION_ZONA[zona]) ? ESTACION_ZONA[zona] : ids[0];
  const est = estacion(estacionInicio);
  const avisos = (estado.avisos || []).filter((a) => a.zonas.includes(zona));
  const accesosZona = (estado.accesos || []).filter((a) => (a.zonas || []).includes(zona)
    && (["accidente", "corte"].includes(a.categoria) || a.nivel >= 2));
  const rm = est ? resumenMarea(est) : null;
  const coef = est ? coeficienteMarea(est) : null;
  const favoritos = favs.map((id) => estado.lugares.find((l) => l.id === id)).filter(Boolean);
  let html = cabecera("Costa de Asturias") + bloqueAvisos(avisos) + bloqueAccesos(accesosZona, 1) +
    `<nav class="segmento" aria-label="Zona de costa">${estado.zonas.map((z) => `<button type="button" data-zona="${z.id}" aria-pressed="${z.id === zona}">${esc(z.nombre)}</button>`).join("")}</nav>` +
    bloqueModos();
  if (favoritos.length) {
    html += `<section class="seccion"><h2>Tus favoritos</h2>${favoritos.map(tarjetaLugar).join("")}</section>`;
  }
  if (est) {
    html += `<section class="tarjeta"><div class="cab"><h2>Marea en ${esc(est.nombre)}</h2><small>${coef ? `Coef. ${coef.coef} (${coef.tag}) · ` : ""}${esc(nombreDia(new Date()))}, ${new Date().toLocaleDateString("es-ES", { day: "numeric", month: "short", timeZone: "Europe/Madrid" })}</small></div>
      <div class="marea-grande"><strong>${esc(rm.titulo)}</strong><span>${esc(rm.detalle)}</span></div>
      ${graficoMarea(est)}${extremosHoy(est)}
      ${ids.length > 1 ? `<div class="chips" role="group" aria-label="Puerto de referencia">${ids.map((id) => `<button type="button" data-est="${id}" aria-pressed="${id === estacionInicio}">${esc(estacion(id)?.nombre || id)}</button>`).join("")}</div>` : ""}
    </section>`;
  }
  html += `<section class="seccion"><h2>Puertos y playas</h2>${lugares.map(tarjetaLugar).join("")}</section>` + pie();
  vista.innerHTML = html;
  vista.querySelectorAll("[data-zona]").forEach((b) => b.addEventListener("click", () => { zona = b.dataset.zona; guardar("costa:zona", zona); estacionInicio = null; pintar(); }));
  vista.querySelectorAll("[data-est]").forEach((b) => b.addEventListener("click", () => { estacionInicio = b.dataset.est; pintar(); }));
  vista.querySelectorAll("[data-fav]").forEach((b) => b.addEventListener("click", () => toggleFav(b.dataset.fav)));
  enlazarModos();
  enlazarGraficos();
}

function panelSurf(l, a, est) {
  const vr = vientoRelativo(a.vientoDir, a.viento, l.orientacion);
  const per = a.swellPer ?? a.olaPer;
  const pot = potenciaOla(a.swell ?? a.ola, per);
  const fase = estadoMareaActual(est);
  const enc = encajeMarea(fase?.fase, l.mareaOptima);
  const orientTxt = l.orientacion != null ? `orient. ${rumbo(l.orientacion)} (${l.orientacion}°)` : "";
  return `<section class="tarjeta lisa"><div class="cab"><h2>Condiciones de surf</h2>${l.fondo ? `<small>Fondo: ${esc(l.fondo)}</small>` : ""}</div>
    <div class="modo-grid">
      <div><span>Viento en la playa</span><strong>${vr ? `${esc(vr.tipo)}` : "–"}</strong><small>${a.viento != null ? `${rumbo(a.vientoDir)} ${num(a.viento, 0)}\u00A0km/h` : ""}${orientTxt ? ` · ${orientTxt}` : ""}</small></div>
      <div><span>Mar de fondo (swell)</span><strong>${a.swell != null ? `${num(a.swell)}\u00A0m` : `${num(a.ola)}\u00A0m`}</strong><small>${per != null ? `pico ${num(per, 0)}\u00A0s` : ""} ${rumbo(a.swellDir ?? a.olaDir)}</small></div>
      <div><span>Mar de viento</span><strong>${a.windWave != null ? `${num(a.windWave)}\u00A0m` : "–"}</strong><small>${a.windWavePer != null ? `periodo ${num(a.windWavePer, 0)}\u00A0s` : "oleaje local"}</small></div>
      <div><span>Energía y marea</span><strong>${pot ? `${pot.kw}\u00A0kW/m` : "–"}</strong><small>${pot ? pot.tag : ""}${enc ? ` · ${enc.texto}` : ""}</small></div>
    </div></section>`;
}

function panelPesca(l, a, est) {
  const coef = coeficienteMarea(est);
  const fase = estadoMareaActual(est);
  const luna = faseLunar();
  const solHoy = estado.sol?.[l.zona]?.[0];
  const tend = tendenciaPresion(a.presionCambio);
  const repunte = fase?.siguiente
    ? `${fase.siguiente.tipo === "pleamar" ? "Pleamar" : "Bajamar"} ${hhmm(new Date(fase.siguiente.t))}`
    : "–";
  const solTxt = solHoy?.amanecer && solHoy?.atardecer
    ? `${hhmm(new Date(solHoy.amanecer))} / ${hhmm(new Date(solHoy.atardecer))}`
    : "–";
  const nubTxt = a.nubes != null ? ` · nubes ${num(a.nubes, 0)}%` : "";
  const alerta = peligroPedrero(a)
    ? `<div class="alerta-pedrero">${ICO.alerta}<span><strong>Precaución en pedreros y rompientes:</strong> mar de fondo con periodo largo (${num(a.swellPer ?? a.olaPer, 0)}\u00A0s) y olas de ${num(a.ola)}\u00A0m pueden traer golpes de mar inesperados.</span></div>`
    : "";
  return `<section class="tarjeta lisa"><div class="cab"><h2>Condiciones de pesca</h2>${coef ? `<small>Coeficiente ${coef.coef} · ${coef.tag}</small>` : ""}</div>
    ${alerta}
    <div class="modo-grid">
      <div><span>Marea y repunte</span><strong>${coef ? `Coef. ${coef.coef}` : "–"}</strong><small>${fase ? `${fase.fase} · próx. ${repunte}` : repunte}</small></div>
      <div><span>Presión atmosférica</span><strong>${a.presion != null ? `${num(a.presion, 0)}\u00A0hPa` : "–"}</strong><small>${tend || "sin tendencia 3 h"}</small></div>
      <div><span>Orto / Ocaso</span><strong>${solTxt}</strong><small>luz solar hoy</small></div>
      <div><span>Fase lunar</span><strong>${luna.icono} ${esc(luna.nombre)}</strong><small>${luna.iluminacion}% iluminada${nubTxt}</small></div>
    </div></section>`;
}

function resumenTiempo3Dias(t) {
  if (!t?.t0 || !Array.isArray(t.temperature_2m) || !t.temperature_2m.length) return "";
  const t0 = new Date(t.t0).getTime(), paso = (t.paso || 3) * 3600000;
  const dias = new Map();
  t.temperature_2m.forEach((temp, i) => {
    const d = new Date(t0 + i * paso), k = diaClave(d);
    if (!dias.has(k)) dias.set(k, { fecha: d, temps: [], vientos: [], dir: [], rachas: [], lluvia: [], cielos: [] });
    const g = dias.get(k);
    if (temp != null) g.temps.push(temp);
    if (t.wind_speed_10m?.[i] != null) { g.vientos.push(t.wind_speed_10m[i]); g.dir.push(t.wind_direction_10m?.[i]); }
    if (t.wind_gusts_10m?.[i] != null) g.rachas.push(t.wind_gusts_10m[i]);
    if (t.precipitation_probability?.[i] != null) g.lluvia.push(t.precipitation_probability[i]);
    if (t.weather_code?.[i] != null) g.cielos.push({ h: d.getHours(), c: t.weather_code[i] });
  });
  const filas = [...dias.values()].slice(0, 3).map((g) => {
    const tMin = g.temps.length ? Math.round(Math.min(...g.temps)) : null;
    const tMax = g.temps.length ? Math.round(Math.max(...g.temps)) : null;
    const vMax = g.vientos.length ? Math.round(Math.max(...g.vientos)) : null;
    const vIdx = vMax != null ? g.vientos.indexOf(Math.max(...g.vientos)) : -1;
    const rMax = g.rachas.length ? Math.round(Math.max(...g.rachas)) : null;
    const llMax = g.lluvia.length ? Math.round(Math.max(...g.lluvia)) : null;
    const cMed = g.cielos.find((x) => x.h >= 12 && x.h <= 16)?.c ?? g.cielos[0]?.c;
    const rangoT = tMin != null ? (tMin === tMax ? `${tMax}\u00A0°C` : `${tMin}–${tMax}\u00A0°C`) : "–";
    const det = [
      CIELO[cMed] || "",
      rangoT,
      vMax != null ? `viento ${rumbo(g.dir[vIdx])} hasta ${vMax}\u00A0km/h${rMax && rMax > vMax + 8 ? ` (rachas ${rMax})` : ""}` : "",
    ].filter(Boolean).join(" · ");
    return `<div class="fila"><strong>${esc(nombreDia(g.fecha, true))}</strong><span>${esc(det)}</span><span class="der">${llMax != null ? `Lluvia ${llMax}%` : ""}</span></div>`;
  }).join("");
  return `<section class="tarjeta lisa"><div class="cab"><h2>Tiempo y viento · 3 días</h2><small>Open-Meteo</small></div><div class="tabla tabla-tiempo">${filas}</div></section>`;
}

function vistaLugar(id) {
  const l = estado.lugares.find((x) => x.id === id);
  if (!l) { location.hash = "#/"; return; }
  const a = ahoraMar(l), est = estacion(l.marea), zonaNom = estado.zonas.find((z) => z.id === l.zona)?.nombre || "";
  const nv = nivelOla(a.ola), fav = esFav(l.id), coef = est ? coeficienteMarea(est) : null;
  const btnFav = `<button type="button" class="btn-ico btn-fav" data-fav="${esc(l.id)}" aria-pressed="${fav}" aria-label="${fav ? "Quitar de favoritos" : "Añadir a favoritos"}" title="Favorito">${ICO.estrella}</button>`;
  const banderaHtml = badgeBandera(l.bandera);
  let html = cabecera(l.nombre, `<a class="atras" href="#/">${ICO.atras}Costa ${esc(zonaNom.toLowerCase())}</a>`,
    `${esc(l.municipio)} · marea de referencia: ${esc(est?.nombre || "—")}${banderaHtml ? ` ${banderaHtml}` : ""}`, btnFav);
  html += bloqueAvisos(avisosLugar(l), 3, true);
  html += bloqueAccesos(accesosLugar(l), 3);
  html += `<section class="cuadros">
    <div class="destacado n${nv}"><span>Oleaje</span><strong>${num(a.ola)}\u00A0m</strong><span>del ${rumbo(a.olaDir)} · ${num(a.olaPer, 0)}\u00A0s</span></div>
    <div><span>Agua</span><strong>${num(a.agua, 0)}\u00A0°C</strong><span>superficie</span></div>
    <div><span>Viento</span><strong>${num(a.viento, 0)}</strong><span>km/h del ${rumbo(a.vientoDir)}${a.racha != null ? ` · rachas ${num(a.racha, 0)}` : ""}</span></div>
    <div><span>Aire</span><strong>${num(a.aire, 0)}\u00A0°C</strong><span>sensación ${num(a.sens, 0)}\u00A0°C</span></div>
    <div><span>Cielo</span><strong class="txt">${esc(CIELO[a.cielo] || "–")}</strong></div>
    <div><span>Índice UV</span><strong>${num(a.uv, 0)}</strong><span>${uvTexto(a.uv)}</span></div>
  </section>`;
  html += bloqueModos();
  if (modo === "surf") html += panelSurf(l, a, est);
  else if (modo === "pesca") html += panelPesca(l, a, est);
  if (est) {
    const rm = resumenMarea(est);
    html += `<section class="tarjeta"><div class="cab"><h2>Marea hoy</h2><small>${coef ? `Coef. ${coef.coef} · ` : ""}${esc(rm.titulo)}</small></div>
      ${graficoMarea(est)}${extremosHoy(est)}<span class="nota">${esc(rm.detalle)}. Horas y alturas oficiales del Instituto Hidrográfico en ${esc(est.nombre)}; la curva entre ellas es aproximada.</span></section>`;
  }
  if (l.mar) {
    html += `<section class="tarjeta"><div class="cab"><h2>Oleaje · 3 días</h2><small>altura (m)</small></div>
      ${graficoOleaje(l.mar, l.tiempo)}<span class="nota">${esc(resumenOleaje(l.mar))} Ámbar desde 1 m, coral desde 2,5 m. Las flechas indican hacia dónde va la ola (arriba es el norte).</span></section>`;
  }
  html += resumenTiempo3Dias(l.tiempo);
  const ae = l.aemet;
  html += `<section class="tarjeta lisa"><div class="cab"><h2>AEMET · playa</h2>${ae?.nombre ? `<small>${esc(ae.nombre)}</small>` : ""}</div>`;
  if (ae?.dias?.length) {
    html += `<div class="tabla">${ae.dias.map((d) => {
      const fuerte = /moderad|fuerte/i.test(`${d.oleaje || ""} ${d.oleajeTarde || ""}`) ? "n1" : "";
      const cieloTxt = [d.cielo, d.cieloTarde && d.cieloTarde !== d.cielo ? `tarde ${d.cieloTarde.toLowerCase()}` : ""].filter(Boolean).join(", ");
      const cielo = cieloTxt.charAt(0).toUpperCase() + cieloTxt.slice(1);
      const vientoTxt = [d.viento, d.vientoTarde && d.vientoTarde !== d.viento ? `tarde ${d.vientoTarde}` : ""].filter(Boolean).join(" / ").toLowerCase();
      const oleajeTxt = [d.oleaje, d.oleajeTarde && d.oleajeTarde !== d.oleaje ? `tarde ${d.oleajeTarde}` : ""].filter(Boolean).join(" / ").toLowerCase();
      return `<div class="fila"><strong>${esc(nombreDia(new Date(`${d.fecha}T12:00:00`)))}</strong>
        <span>${esc(cielo)}${vientoTxt ? ` · viento ${esc(vientoTxt)}` : ""}${d.tMax ? ` · ${esc(d.tMax)}\u00A0°C` : ""}${d.tAgua ? ` · agua ${esc(d.tAgua)}\u00A0°C` : ""}</span>
        <span class="der ${fuerte}">Oleaje ${esc(oleajeTxt || "–")}</span></div>`;
    }).join("")}</div>`;
  } else {
    html += `<span class="nota">${l.tieneAemet ? "La predicción de AEMET para esta playa aún no está disponible." : "AEMET no tiene predicción específica para este lugar; los datos de arriba son de Open-Meteo."}</span>`;
  }
  html += `</section>`;
  const cams = l.webcams || [];
  html += `<section class="seccion"><h2>${cams.length > 1 ? "Webcams" : "Webcam"}</h2><div class="webcam">${cams.length
    ? `<span class="nota">En directo en la web de ${esc([...new Set(cams.map((c) => c.fuente))].join(" y "))}; se abre aparte.</span>
       ${cams.map((c) => `<a class="boton ${cams.length > 1 ? "sec" : ""}" href="${esc(c.url)}" target="_blank" rel="noopener" style="justify-content:space-between">${esc(c.nombre)} ${ICO.fuera}</a>`).join("")}`
    : `<span class="nota">Todavía no tenemos una webcam pública para este lugar.</span>`}</div></section>`;
  html += bloqueSeguridad() + pie();
  vista.innerHTML = html;
  vista.querySelectorAll("[data-fav]").forEach((b) => b.addEventListener("click", () => toggleFav(b.dataset.fav)));
  enlazarModos();
  enlazarGraficos();
}

function vistaMareas() {
  const ests = Object.values(estado.mareas || {}).sort((a, b) => Number(b.id) - Number(a.id)); // de oeste a este
  if (!estacion(estacionMareas)) estacionMareas = ests[0]?.id;
  const est = estacion(estacionMareas);
  let html = cabecera("Mareas") + `<div class="chips" style="padding:0 20px" role="group" aria-label="Puerto">${ests.map((e) =>
    `<button type="button" data-est="${e.id}" aria-pressed="${e.id === estacionMareas}">${esc(e.nombre)}</button>`).join("")}</div>`;
  if (est) {
    const rm = resumenMarea(est);
    const coefHoy = coeficienteMarea(est);
    html += `<section class="tarjeta"><div class="cab"><h2>${esc(est.nombre)} · hoy</h2>${coefHoy ? `<small>Coef. ${coefHoy.coef} · ${coefHoy.tag}</small>` : ""}</div>
      <div class="marea-grande"><strong>${esc(rm.titulo)}</strong><span>${esc(rm.detalle)}</span></div>${graficoMarea(est)}</section>`;
    const porDia = {};
    for (const e of est.extremos) {
      const d = new Date(e.t), k = diaClave(d);
      if (k < diaClave(new Date())) continue;
      (porDia[k] = porDia[k] || { fecha: d, p: [], b: [] })[e.tipo === "pleamar" ? "p" : "b"].push(e);
    }
    html += `<section class="tarjeta lisa"><div class="cab"><h2>Próximos 7 días</h2><small>hora de España</small></div>
      <div class="tabla tabla-mareas"><div class="fila"><span></span><span class="p">Pleamares</span><span>Bajamares</span></div>
      ${Object.values(porDia).slice(0, 7).map((d) => {
        const cDia = coeficienteMarea(est, d.fecha);
        return `<div class="fila"><strong>${esc(nombreDia(d.fecha, true))} ${d.fecha.toLocaleDateString("es-ES", { day: "numeric", timeZone: "Europe/Madrid" })}${cDia ? `<br><small style="color:var(--suave);font-weight:500">Coef. ${cDia.coef}</small>` : ""}</strong>
        <span class="p">${d.p.map((e) => `${hhmm(new Date(e.t))} <small>${num(e.h, 1)}\u00A0m</small>`).join("<br>")}</span>
        <span>${d.b.map((e) => `${hhmm(new Date(e.t))} <small>${num(e.h, 1)}\u00A0m</small>`).join("<br>")}</span></div>`;
      }).join("")}</div></section>`;
  }
  html += pie();
  vista.innerHTML = html;
  vista.querySelectorAll("[data-est]").forEach((b) => b.addEventListener("click", () => { estacionMareas = b.dataset.est; guardar("costa:estacion", estacionMareas); pintar(); }));
  vista.querySelector('.chips [aria-pressed="true"]')?.scrollIntoView({ inline: "center", block: "nearest" });
  enlazarGraficos();
}

function actualizarCapasMapa() {
  if (!mapa || !window.L) return;
  if (capaBase) { mapa.removeLayer(capaBase); capaBase = null; }
  if (capaRef) { mapa.removeLayer(capaRef); capaRef = null; }
  capaOsm = false;
  const claro = temaActual() === "light";
  const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/";
  const baseNombre = claro ? "World_Light_Gray_Base" : "World_Dark_Gray_Base";
  const refNombre = claro ? "World_Light_Gray_Reference" : "World_Dark_Gray_Reference";
  capaBase = L.tileLayer(`${ESRI}${baseNombre}/MapServer/tile/{z}/{y}/{x}`, {
    maxZoom: 16,
    attribution: 'Mapa © <a href="https://www.esri.com/">Esri</a>, HERE, Garmin, © OpenStreetMap',
  }).addTo(mapa);
  capaRef = L.tileLayer(`${ESRI}${refNombre}/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 16 }).addTo(mapa);
  let fallos = 0;
  capaBase.on("tileerror", () => {
    if (++fallos !== 4 || !mapa) return;
    if (capaBase) mapa.removeLayer(capaBase);
    if (capaRef) mapa.removeLayer(capaRef);
    capaOsm = true;
    capaBase = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 16,
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(mapa);
    capaRef = null;
  });
}

async function vistaMapa() {
  vista.innerHTML = cabecera("Mapa") +
    `<div class="leyenda"><span><i style="background:var(--agua-linea)"></i>Ola &lt; 1 m</span><span><i style="background:var(--ambar)"></i>1 – 2,5 m</span><span><i style="background:var(--coral)"></i>≥ 2,5 m</span></div>
    <div id="mapa" role="region" aria-label="Mapa de puertos y playas"><p class="cargando">Cargando mapa…</p></div>` + pie();
  try {
    await cargarLeaflet();
  } catch (e) {
    const el = document.getElementById("mapa");
    if (el) el.innerHTML = '<p class="vacio">No se ha podido cargar el mapa.</p>';
    return;
  }
  if (!location.hash.startsWith("#/mapa") || !document.getElementById("mapa")) return;
  if (mapa) { mapa.remove(); mapa = null; }
  document.getElementById("mapa").innerHTML = "";
  mapa = L.map("mapa", { zoomSnap: 0.25 });
  actualizarCapasMapa();
  const caja = L.latLngBounds(estado.lugares.map((l) => [l.lat, l.lon]));
  mapa.fitBounds(caja, { padding: [22, 22], maxZoom: 12, animate: false });
  const cols = ["#5EE0D6", "#F2B33D", "#F07167"];
  const borde = temaActual() === "light" ? "#FFFFFF" : "#0C1822";
  for (const l of estado.lugares) {
    const a = ahoraMar(l);
    const camLink = l.webcams?.length ? `<a href="${esc(l.webcams[0].url)}" target="_blank" rel="noopener">Ver webcam ↗</a>` : "";
    L.circleMarker([l.lat, l.lon], {
      radius: l.tipo === "puerto" ? 8 : 10,
      color: borde,
      weight: 2.5,
      fillColor: cols[nivelOla(a.ola)],
      fillOpacity: 1,
    }).addTo(mapa).bindPopup(
      `<strong>${esc(l.nombre)}</strong><br>Ola ${num(a.ola)}\u00A0m · agua ${num(a.agua, 0)}\u00A0°C<div class="popup-links"><a href="#/lugar/${esc(l.id)}">Ver detalle</a>${camLink}</div>`
    );
  }
}

function pintarCamarasLista() {
  const cont = document.getElementById("cam-lista");
  if (!cont) return;
  const q = camFiltro.q.trim().toLowerCase();
  const coincide = (l, c) => {
    if (camFiltro.zona !== "todas" && l.zona !== camFiltro.zona) return false;
    if (camFiltro.tipo !== "todos" && l.tipo !== camFiltro.tipo) return false;
    if (!q) return true;
    return `${c.nombre} ${l.nombre} ${l.municipio} ${c.fuente}`.toLowerCase().includes(q);
  };
  const tarjetaCam = (l, c) => `<a class="boton sec cam-card" href="${esc(c.url)}" target="_blank" rel="noopener">
    <span>${esc(c.nombre)}<br><small>${esc(l.nombre)} · ${esc(c.fuente)}</small></span>${ICO.fuera}</a>`;

  let html = "";
  const camFavs = favs
    .map((id) => estado.lugares.find((l) => l.id === id))
    .filter((l) => l && (l.webcams || []).length)
    .flatMap((l) => l.webcams.filter((c) => coincide(l, c)).map((c) => tarjetaCam(l, c)));
  if (camFavs.length) {
    html += `<section class="seccion"><h2>Favoritas</h2><div class="grid-camaras">${camFavs.join("")}</div></section>`;
  }
  for (const z of estado.zonas) {
    if (camFiltro.zona !== "todas" && camFiltro.zona !== z.id) continue;
    const cards = estado.lugares
      .filter((l) => l.zona === z.id && (l.webcams || []).length)
      .flatMap((l) => l.webcams.filter((c) => coincide(l, c)).map((c) => tarjetaCam(l, c)));
    if (!cards.length) continue;
    html += `<section class="seccion"><h2>${esc(z.nombre)}</h2><div class="grid-camaras">${cards.join("")}</div></section>`;
  }
  cont.innerHTML = html || '<p class="vacio">Ninguna webcam coincide con ese filtro.</p>';
}

function vistaCamaras() {
  let html = cabecera("Cámaras") + `<div class="filtros-cam">
    <input type="search" id="cam-buscar" class="buscador" value="${esc(camFiltro.q)}" placeholder="Buscar playa, puerto o concejo…" aria-label="Buscar webcam">
    <div class="chips" role="group" aria-label="Filtrar por zona">
      <button type="button" data-cz="todas" aria-pressed="${camFiltro.zona === "todas"}">Todas</button>
      ${estado.zonas.map((z) => `<button type="button" data-cz="${z.id}" aria-pressed="${camFiltro.zona === z.id}">${esc(z.nombre)}</button>`).join("")}
    </div>
    <div class="chips" role="group" aria-label="Filtrar por tipo">
      <button type="button" data-ct="todos" aria-pressed="${camFiltro.tipo === "todos"}">Playas y puertos</button>
      <button type="button" data-ct="playa" aria-pressed="${camFiltro.tipo === "playa"}">Solo playas</button>
      <button type="button" data-ct="puerto" aria-pressed="${camFiltro.tipo === "puerto"}">Solo puertos</button>
    </div>
  </div><div id="cam-lista"></div>
  <p class="fuentes">Webcams en directo de <a href="https://www.webcamsdeasturias.com/" target="_blank" rel="noopener">Webcams de Asturias</a> y otras webs: se abren en su página. Si conoces otra buena para algún sitio, se puede añadir.</p>` + pie();
  vista.innerHTML = html;
  pintarCamarasLista();
  document.getElementById("cam-buscar").addEventListener("input", (e) => { camFiltro.q = e.target.value; pintarCamarasLista(); });
  vista.querySelectorAll("[data-cz]").forEach((b) => b.addEventListener("click", () => {
    camFiltro.zona = b.dataset.cz;
    vista.querySelectorAll("[data-cz]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    pintarCamarasLista();
  }));
  vista.querySelectorAll("[data-ct]").forEach((b) => b.addEventListener("click", () => {
    camFiltro.tipo = b.dataset.ct;
    vista.querySelectorAll("[data-ct]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    pintarCamarasLista();
  }));
}

// ---------- navegación ----------
function pintar() {
  if (!estado || !vista) return;
  const [seccion, arg] = location.hash.replace(/^#\/?/, "").split("/");
  const tab = { "": "costa", lugar: "costa", mareas: "mareas", mapa: "mapa", camaras: "camaras" }[seccion] || "costa";
  document.querySelectorAll(".pestanas a").forEach((a) => { if (a.dataset.tab === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); });
  appEl?.classList.toggle("app-ancho", seccion === "mapa" || seccion === "camaras");
  if (seccion !== "mapa" && mapa) { mapa.remove(); mapa = null; capaBase = null; capaRef = null; }
  if (seccion === "lugar") vistaLugar(arg);
  else if (seccion === "mareas") vistaMareas();
  else if (seccion === "mapa") vistaMapa();
  else if (seccion === "camaras") vistaCamaras();
  else vistaInicio();
  document.getElementById("btn-refrescar")?.addEventListener("click", () => cargar(true));
  document.getElementById("btn-tema")?.addEventListener("click", () => aplicarTema(temaActual() === "light" ? "dark" : "light"));
}

if (ES_BROWSER) {
  addEventListener("hashchange", () => { pintar(); scrollTo(0, 0); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - ultimoFetchMs > THROTTLE_VIS_MS) cargar(); });
  setInterval(() => { if (!document.hidden && !location.hash.startsWith("#/mapa")) cargar(); }, REFRESCO_MS);

  // Arranque instantáneo desde caché local si existe
  estado = leerJson("costa:ultimo", null);
  if (estado) pintar();
  cargar();

  // ---------- instalación ----------
  if ("serviceWorker" in navigator) addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  (function avisoInstalar() {
    const caja = document.getElementById("instalar"), CLAVE = "costa:instalar-cerrado";
    if (!caja) return;
    const instalada = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    if (instalada || leer(CLAVE)) return;
    const ua = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const interno = /FBAN|FBAV|Instagram|Line\/|; wv\)|WhatsApp/i.test(ua);
    let peticion = null;
    const mostrar = (m) => { caja.classList.remove("modo-android", "modo-ios", "modo-interno"); caja.classList.add(`modo-${m}`); caja.hidden = false; };
    const ocultar = (rec) => { caja.hidden = true; if (rec) guardar(CLAVE, "1"); };
    caja.querySelector(".cerrar-instalar").addEventListener("click", () => ocultar(true));
    caja.querySelector(".si").addEventListener("click", async () => {
      if (!peticion) return;
      peticion.prompt();
      const { outcome } = await peticion.userChoice;
      peticion = null; ocultar(outcome === "accepted");
    });
    addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); peticion = e; if (!leer(CLAVE)) mostrar("android"); });
    addEventListener("appinstalled", () => ocultar(true));
    setTimeout(() => { if (!caja.hidden || leer(CLAVE)) return; if (interno) mostrar("interno"); else if (ios) mostrar("ios"); }, 1500);
  })();
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    coeficienteMarea,
    faseLunar,
    vientoRelativo,
    potenciaOla,
    indiceAhora,
    valSerie,
    estadoMareaActual,
    tendenciaPresion,
    peligroPedrero,
    avisosLugar,
    accesosLugar,
    badgeBandera,
  };
}
