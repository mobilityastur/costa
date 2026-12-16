#!/usr/bin/env python3
"""Junta mareas (Instituto Hidrográfico de la Marina), oleaje y tiempo (Open-Meteo),
predicción de playas y avisos (AEMET) para los lugares de lugares.json y escribe estado.json.

Uso: python3 scripts/actualizar.py --salida out [--previo previo] [--solo-si-cambia]
Solo biblioteca estándar. La clave de AEMET va en la variable AEMET_API_KEY.
"""
import argparse
import gzip
import hashlib
import io
import json
import math
import os
import re
import sys
import tarfile
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

RAIZ = Path(__file__).resolve().parent.parent
MADRID = ZoneInfo("Europe/Madrid")
UA = "mobilityastur-costa/1.2 (+https://github.com/mobilityastur/costa)"
URL_IHM = "https://ideihm.covam.es/api-ihm/getmarea?request=gettide&id={id}&format=json&month={mes}"
URL_MARINA = "https://marine-api.open-meteo.com/v1/marine"
URL_TIEMPO = "https://api.open-meteo.com/v1/forecast"
URL_AEMET_PLAYA = "https://opendata.aemet.es/opendata/api/prediccion/especifica/playa/{codigo}"
URL_AEMET_AVISOS = "https://opendata.aemet.es/opendata/api/avisos_cap/ultimoelaborado/area/63"
URL_CARRETERA = "https://raw.githubusercontent.com/mobilityastur/carretera/datos/estado.json"
RADIO_ACCESOS_KM = 12.0
CATEGORIAS_ACCESO = {"accidente", "corte", "meteo", "obstaculo", "retencion"}
HORAS = 72  # 3 días de previsión
PASO_GRAFICO = 3  # el gráfico de oleaje va cada 3 h
REFRESCO_AEMET_PLAYAS = timedelta(hours=6)
MAX_PLAYAS_POR_PASADA = 6
CACHE_MAREAS_MAX = timedelta(hours=20)
MAX_EDAD_SIN_PUSH = timedelta(minutes=55)

VARS_MAR = [
    "wave_height",
    "wave_direction",
    "wave_period",
    "swell_wave_height",
    "swell_wave_direction",
    "swell_wave_period",
    "swell_wave_peak_period",
    "wind_wave_height",
    "wind_wave_direction",
    "wind_wave_period",
    "sea_surface_temperature",
]
VARS_TIEMPO = [
    "temperature_2m",
    "apparent_temperature",
    "wind_speed_10m",
    "wind_direction_10m",
    "wind_gusts_10m",
    "weather_code",
    "uv_index",
    "precipitation_probability",
    "pressure_msl",
    "cloud_cover",
]
NIVELES = {"amarillo": 1, "naranja": 2, "rojo": 3}


# ---------- utilidades ----------

def descargar(url, cabeceras=None, intentos=3, espera=4):
    h = {"User-Agent": UA, "Accept": "*/*", "Accept-Encoding": "gzip"}
    h.update(cabeceras or {})
    ultimo = None
    for i in range(intentos):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=60) as r:
                raw = r.read()
                enc = (r.headers.get("Content-Encoding") or "").lower()
                if "gzip" in enc and raw[:2] == b"\x1f\x8b":
                    return gzip.decompress(raw)
                return raw
        except Exception as e:  # noqa: BLE001
            ultimo = e
            print(f"  aviso: {url[:90]} intento {i + 1}: {e}", file=sys.stderr)
            if getattr(e, "code", None) == 429:
                break  # límite de peticiones: reintentar solo lo empeora
            time.sleep(espera * (i + 1))
    raise RuntimeError(f"no se pudo descargar {url[:90]}: {ultimo}")


def json_url(url, cabeceras=None, codificacion="utf-8"):
    return json.loads(descargar(url, cabeceras).decode(codificacion))


def iso(d):
    return d.astimezone(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z") if d else None


def fecha(s):
    if not s:
        return None
    try:
        d = datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
        return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def distancia(a_lat, a_lon, b_lat, b_lon):
    x = (b_lon - a_lon) * math.cos(math.radians((a_lat + b_lat) / 2))
    return math.hypot(x, b_lat - a_lat)


def distancia_km(a_lat, a_lon, b_lat, b_lon):
    r = 6371.0
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    dp = math.radians(b_lat - a_lat)
    dl = math.radians(b_lon - a_lon)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(h)))


def redondear(v, n=1):
    return None if v is None else round(v, n)


# ---------- mareas (IHM) ----------

def mareas_vigentes(mareas_prev, estaciones, hora_prev_iso, ahora):
    """Comprueba si las mareas cacheadas siguen siendo válidas (>= 6 días futuros y del día o < 20 h)."""
    if not isinstance(mareas_prev, dict) or not estaciones:
        return False
    hora_prev = fecha(hora_prev_iso)
    if not hora_prev or hora_prev > ahora:
        return False
    mismo_dia = hora_prev.astimezone(MADRID).date() == ahora.astimezone(MADRID).date()
    if not mismo_dia and (ahora - hora_prev) >= CACHE_MAREAS_MAX:
        return False
    min_req = ahora - timedelta(hours=12)
    max_req = ahora + timedelta(days=6)
    for est in estaciones:
        datos = mareas_prev.get(est["id"])
        if not isinstance(datos, dict):
            return False
        extremos = datos.get("extremos") or []
        if len(extremos) < 12:
            return False
        tiempos = [fecha(e.get("t")) for e in extremos]
        tiempos = [t for t in tiempos if t is not None]
        if not tiempos or min(tiempos) > min_req or max(tiempos) < max_req:
            return False
    return True


def leer_mareas(estaciones, ahora=None):
    """Pleamares y bajamares desde ayer hasta dentro de 8 días. La API da la hora en UTC."""
    ahora = ahora or datetime.now(timezone.utc)
    hoy = ahora.astimezone(MADRID).date()
    meses = sorted({(hoy - timedelta(days=1)).strftime("%Y%m"), (hoy + timedelta(days=8)).strftime("%Y%m")})
    desde = ahora - timedelta(days=1, hours=12)
    hasta = ahora + timedelta(days=8)
    salida = {}
    for est in estaciones:
        extremos = []
        for mes in meses:
            j = json_url(URL_IHM.format(id=est["id"], mes=mes))
            for m in j["mareas"]["datos"]["marea"]:
                t = datetime.fromisoformat(f'{m["fecha"]}T{m["hora"]}').replace(tzinfo=timezone.utc)
                if desde <= t <= hasta:
                    extremos.append({
                        "t": iso(t),
                        "h": round(float(m["altura"]), 2),
                        "tipo": "pleamar" if m["tipo"].lower().startswith("plea") else "bajamar",
                    })
        extremos.sort(key=lambda e: e["t"])
        item = {"id": est["id"], "nombre": est["nombre"], "extremos": extremos}
        if est.get("amp100") is not None:
            item["amp100"] = est["amp100"]
        salida[est["id"]] = item
        time.sleep(0.2)
    return salida


# ---------- Open-Meteo (varios puntos en una sola petición y deduplicación por celda) ----------

def open_meteo(url, lugares, variables, extra=None):
    params = {
        "latitude": ",".join(f'{l["lat"]:.4f}' for l in lugares),
        "longitude": ",".join(f'{l["lon"]:.4f}' for l in lugares),
        "hourly": ",".join(variables),
        "timezone": "UTC",
        "forecast_days": 4,
    }
    params.update(extra or {})
    j = json_url(f"{url}?{urllib.parse.urlencode(params)}")
    if isinstance(j, dict):
        if j.get("error"):
            raise RuntimeError(j.get("reason"))
        j = [j]
    return j


def series(res, variables, ahora=None):
    """Recorta cada serie a las próximas HORAS horas empezando en la hora actual."""
    ahora = ahora or datetime.now(timezone.utc)
    hourly = res.get("hourly") or {}
    tiempos = [datetime.fromisoformat(t).replace(tzinfo=timezone.utc) for t in hourly.get("time", [])]
    if not tiempos:
        return {"t0": iso(ahora), "paso": PASO_GRAFICO}
    inicio = ahora.replace(minute=0, second=0, microsecond=0)
    i0 = next((i for i, t in enumerate(tiempos) if t >= inicio), 0)
    sal = {"t0": iso(tiempos[i0]), "paso": PASO_GRAFICO}
    for v in variables:
        vals = hourly.get(v, [])
        if v == "sea_surface_temperature":
            sst = next((x for x in vals[i0:i0 + 12] if x is not None), None)
            sal[v] = [redondear(sst, 1)] if sst is not None else []
        else:
            sal[v] = [redondear(x, 1) for x in vals[i0:i0 + HORAS:PASO_GRAFICO]]

    if "pressure_msl" in variables:
        pres = hourly.get("pressure_msl", [])
        if i0 >= 3 and i0 < len(pres) and pres[i0] is not None and pres[i0 - 3] is not None:
            sal["presionCambio3h"] = round(pres[i0] - pres[i0 - 3], 1)

    daily = res.get("daily") or {}
    d_tiempos = daily.get("time") or []
    d_sr = daily.get("sunrise") or []
    d_ss = daily.get("sunset") or []
    if d_tiempos and d_sr and d_ss:
        hoy_mad = ahora.astimezone(MADRID).date().isoformat()
        sol = []
        for dia, sr, ss in zip(d_tiempos, d_sr, d_ss):
            if dia >= hoy_mad:
                sol.append({"dia": dia, "amanecer": iso(fecha(sr)), "atardecer": iso(fecha(ss))})
            if len(sol) >= 3:
                break
        if sol:
            sal["_sol"] = sol
    return sal


def open_meteo_agrupado(url, lugares, variables, extra=None, paso_deg=0.04, ahora=None):
    """Agrupa lugares cercanos por celda para no repetir coordenadas en Open-Meteo."""
    if not lugares:
        return []
    buckets = {}
    reps = []
    mapa_rep = []
    for l in lugares:
        clave = (round(l["lat"] / paso_deg), round(l["lon"] / paso_deg))
        if clave not in buckets:
            buckets[clave] = len(reps)
            reps.append(l)
        mapa_rep.append(buckets[clave])
    crudos = open_meteo(url, reps, variables, extra=extra)
    elaborados = [series(r, variables, ahora=ahora) for r in crudos]
    return [dict(elaborados[idx]) for idx in mapa_rep]


# ---------- AEMET ----------

def aemet(url, clave):
    meta = json_url(url, {"api_key": clave, "Accept": "application/json"}, "latin-1")
    if meta.get("estado") == 404:
        return None
    if meta.get("estado") not in (200, None) or not meta.get("datos"):
        raise RuntimeError(f"AEMET: {meta.get('estado')} {meta.get('descripcion')}")
    return descargar(meta["datos"])


def leer_playa(codigo, clave, ahora=None):
    ahora = ahora or datetime.now(timezone.utc)
    datos = aemet(URL_AEMET_PLAYA.format(codigo=codigo), clave)
    if datos is None:
        return None
    j = json.loads(datos.decode("latin-1"))
    j = j[0] if isinstance(j, list) else j
    dias = []
    for d in j.get("prediccion", {}).get("dia", [])[:3]:
        f = str(d.get("fecha", ""))
        dias.append({
            "fecha": f"{f[:4]}-{f[4:6]}-{f[6:8]}" if len(f) == 8 else f,
            "cielo": (d.get("estadoCielo") or {}).get("descripcion1"),
            "cieloTarde": (d.get("estadoCielo") or {}).get("descripcion2"),
            "viento": (d.get("viento") or {}).get("descripcion1"),
            "vientoTarde": (d.get("viento") or {}).get("descripcion2"),
            "oleaje": (d.get("oleaje") or {}).get("descripcion1"),
            "oleajeTarde": (d.get("oleaje") or {}).get("descripcion2"),
            "tMax": (d.get("tMaxima") or {}).get("valor1"),
            "sensacion": (d.get("sTermica") or {}).get("descripcion1"),
            "tAgua": (d.get("tAgua") or {}).get("valor1"),
            "uv": (d.get("uvMax") or {}).get("valor1"),
        })
    return {"elaborado": j.get("elaborado"), "nombre": j.get("nombre"), "dias": dias, "descargado": iso(ahora)}


def texto(el, nombre):
    for c in el.iter():
        if c.tag.rsplit("}", 1)[-1] == nombre:
            return c.text.strip() if c.text else None
    return None


def hijos(el, nombre):
    return [c for c in el if c.tag.rsplit("}", 1)[-1] == nombre]


def leer_cap(xml_bytes, ahora=None):
    ahora = ahora or datetime.now(timezone.utc)
    raiz = ET.fromstring(xml_bytes)
    if (texto(raiz, "msgType") or "").lower() == "cancel":
        return []
    sal = []
    for info in hijos(raiz, "info"):
        if not (texto(info, "language") or "").lower().startswith("es"):
            continue
        params = {texto(p, "valueName") or "": texto(p, "value") or "" for p in hijos(info, "parameter")}
        nivel = (params.get("AEMET-Meteoalerta nivel") or "").lower()
        if nivel not in NIVELES:
            continue
        fin = fecha(texto(info, "expires"))
        if fin and fin < ahora:
            continue
        inicio = fecha(texto(info, "onset")) or fecha(texto(info, "effective"))
        fen = params.get("AEMET-Meteoalerta fenomeno", "")
        fen = fen.split(";", 1)[-1] if fen else ""
        if not fen:
            m = re.search(r"[Aa]viso (?:especial )?de (.+?) de nivel", texto(info, "event") or "")
            fen = m.group(1) if m else (texto(info, "event") or "")
        for area in hijos(info, "area"):
            poli = []
            for par in (texto(area, "polygon") or "").split():
                la, _, lo = par.partition(",")
                try:
                    poli.append((float(la), float(lo)))
                except ValueError:
                    pass
            zona = next((texto(g, "value") for g in hijos(area, "geocode")
                         if "zona" in (texto(g, "valueName") or "").lower()), None)
            sal.append({
                "zona": zona,
                "zonaNombre": texto(area, "areaDesc"),
                "nivel": nivel,
                "nivelNum": NIVELES[nivel],
                "fenomeno": fen[:1].upper() + fen[1:],
                "texto": texto(info, "description"),
                "inicio": iso(inicio),
                "fin": iso(fin),
                "ahora": bool(inicio is None or inicio <= ahora),
                "poligono": poli,
            })
    return sal


def leer_avisos(clave, ahora=None):
    ahora = ahora or datetime.now(timezone.utc)
    datos = aemet(URL_AEMET_AVISOS, clave)
    if datos is None:
        return []
    avisos = []
    try:
        with tarfile.open(fileobj=io.BytesIO(datos), mode="r:*") as tar:
            for m in tar.getmembers():
                if m.isfile() and m.name.lower().endswith(".xml"):
                    avisos.extend(leer_cap(tar.extractfile(m).read(), ahora=ahora))
    except tarfile.ReadError:
        avisos.extend(leer_cap(datos, ahora=ahora))
    # une tramos seguidos de un mismo aviso
    avisos.sort(key=lambda a: (a["zona"] or "", a["fenomeno"], a["nivelNum"], a["inicio"] or ""))
    unidos = []
    for a in avisos:
        p = unidos[-1] if unidos else None
        if (p and (p["zona"], p["fenomeno"], p["nivel"]) == (a["zona"], a["fenomeno"], a["nivel"])
                and p["fin"] and a["inicio"] and fecha(a["inicio"]) <= fecha(p["fin"]) + timedelta(minutes=2)):
            if (fecha(a["fin"]) or ahora) > (fecha(p["fin"]) or ahora):
                p["fin"] = a["fin"]
            p["ahora"] = p["ahora"] or a["ahora"]
            continue
        unidos.append(dict(a))
    return unidos


def en_poligono(lat, lon, poli):
    dentro, j = False, len(poli) - 1
    for i in range(len(poli)):
        yi, xi = poli[i]
        yj, xj = poli[j]
        if (xi > lon) != (xj > lon) and lat < (yj - yi) * (lon - xi) / ((xj - xi) or 1e-12) + yi:
            dentro = not dentro
        j = i
    return dentro


def cerca_de(lat, lon, poli, margen=0.04):
    """Dentro del polígono o a menos de ~4 km de él (las playas quedan justo en el borde)."""
    if en_poligono(lat, lon, poli):
        return True
    return any(en_poligono(lat + dy, lon + dx, poli)
               for dy in (-margen, 0, margen) for dx in (-margen, 0, margen))


def avisos_para_lugar(lat, lon, avisos):
    """Devuelve los avisos activos/previstos para un punto evitando duplicados en límites de zona."""
    mejores = {}
    for a in avisos:
        poli = a.get("poligono") or []
        dentro = en_poligono(lat, lon, poli)
        if not dentro and not cerca_de(lat, lon, poli):
            continue
        dist = 0.0 if dentro else min((distancia(lat, lon, py, px) for py, px in poli), default=999.0)
        rank = (0 if dentro else 1, dist)
        clave = (a.get("fenomeno"), a.get("nivel"), a.get("inicio"), a.get("fin"))
        if clave not in mejores or rank < mejores[clave][0]:
            mejores[clave] = (rank, {k: v for k, v in a.items() if k != "poligono"})
    elegidos = [par[1] for par in mejores.values()]
    elegidos.sort(key=lambda x: (not x["ahora"], -x["nivelNum"], x["inicio"] or "", x.get("zona") or ""))
    return elegidos


def id_aviso(a):
    base = f'{a.get("fenomeno", "")}|{a.get("nivel", "")}|{a.get("inicio", "")}|{a.get("fin", "")}|{a.get("texto", "")}'
    return hashlib.sha1(base.encode("utf-8")).hexdigest()[:10]


def combinar_nombres_zona(nombres):
    unicos = []
    for n in nombres:
        if n and n not in unicos:
            unicos.append(n)
    if not unicos:
        return ""
    if len(unicos) == 1:
        return unicos[0]
    norm = " | ".join(unicos).lower()
    if "occidental asturiano" in norm and "oriental asturiano" in norm and len(unicos) == 2:
        return "Litoral occidental y oriental asturiano"
    limpios = [re.sub(r"^Costa\s*-\s*", "", n).strip() for n in unicos]
    return " y ".join(limpios)


def fusionar_banner(pares_lugar_avisos):
    """Agrupa avisos idénticos entre zonas limítrofes para el banner."""
    grupos = {}
    orden = []
    for l, lista_av in pares_lugar_avisos:
        for a in lista_av:
            aid = id_aviso(a)
            if aid not in grupos:
                grupos[aid] = {
                    **a,
                    "id": aid,
                    "_nombres": [],
                    "zonas": [],
                }
                orden.append(grupos[aid])
            g = grupos[aid]
            if a.get("zonaNombre") and a["zonaNombre"] not in g["_nombres"]:
                g["_nombres"].append(a["zonaNombre"])
            if l["zona"] not in g["zonas"]:
                g["zonas"].append(l["zona"])
    banner = []
    for g in orden:
        nombres = g.pop("_nombres")
        g["zonaNombre"] = combinar_nombres_zona(nombres)
        banner.append(g)
    banner.sort(key=lambda a: (not a["ahora"], -a["nivelNum"], a["inicio"] or ""))
    return banner


# ---------- accesos (Carretera) ----------

def leer_accesos():
    """Lee incidencias relevantes de movilidad desde mobilityastur/carretera."""
    d = json_url(URL_CARRETERA)
    vistos = {}
    for z in d.get("zonas") or []:
        for inc in z.get("incidencias") or []:
            iid = str(inc.get("id") or "").strip()
            lat, lon = inc.get("lat"), inc.get("lon")
            if not iid or iid in vistos or lat is None or lon is None:
                continue
            cat = (inc.get("categoria") or "").lower()
            nivel = inc.get("nivel") or 0
            if cat not in CATEGORIAS_ACCESO and nivel < 2:
                continue
            vistos[iid] = {
                "id": iid,
                "nivel": nivel,
                "categoria": cat,
                "titulo": inc.get("titulo") or "",
                "detalle": inc.get("detalle") or "",
                "via": inc.get("via") or "",
                "lat": float(lat),
                "lon": float(lon),
            }
    return list(vistos.values())


def accesos_para_lugares(lugares, incidencias, radio_km=RADIO_ACCESOS_KM):
    """Asocia a cada lugar hasta 3 incidencias cercanas (< radio_km) y devuelve las activas deduplicadas."""
    refs_por_lugar = []
    usados = {}
    for l in lugares:
        cercanos = []
        for inc in incidencias:
            lat, lon = inc.get("lat"), inc.get("lon")
            if lat is None or lon is None:
                continue
            km = distancia_km(l["lat"], l["lon"], lat, lon)
            if km <= radio_km:
                prio = 0 if inc.get("categoria") in ("accidente", "corte") else 1
                cercanos.append((prio, -(inc.get("nivel") or 0), km, inc))
        cercanos.sort(key=lambda x: (x[0], x[1], x[2]))
        top = cercanos[:3]
        refs = []
        for _, _, km, inc in top:
            iid = inc["id"]
            refs.append({"id": iid, "km": round(km, 1)})
            if iid not in usados:
                usados[iid] = {**inc, "zonas": []}
            if l["zona"] not in usados[iid]["zonas"]:
                usados[iid]["zonas"].append(l["zona"])
        refs_por_lugar.append(refs)
    lista = sorted(
        usados.values(),
        key=lambda x: (0 if x.get("categoria") in ("accidente", "corte") else 1, -(x.get("nivel") or 0), x["via"], x["id"]),
    )
    return refs_por_lugar, lista


# ---------- caché y comparación ----------

def leer_cache_previo(dir_previo):
    if not dir_previo:
        return {}, None
    p = Path(dir_previo)
    cache_gz = p / "cache.json.gz"
    cache_json = p / "cache.json"
    previo = {}
    if cache_gz.exists() and cache_gz.stat().st_size > 0:
        try:
            with gzip.open(cache_gz, "rt", encoding="utf-8") as f:
                previo = json.load(f)
        except Exception:  # noqa: BLE001
            previo = {}
    if not previo and cache_json.exists():
        try:
            previo = json.loads(cache_json.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            previo = {}
    estado_prev = None
    est_path = p / "estado.json"
    if est_path.exists():
        try:
            estado_prev = json.loads(est_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            estado_prev = None
    return previo, estado_prev


def firma_sin_reloj(estado):
    copia = json.loads(json.dumps(estado, ensure_ascii=False))
    copia.pop("actualizado", None)
    for f in (copia.get("fuentes") or {}).values():
        if isinstance(f, dict):
            f.pop("hora", None)
            f.pop("cache", None)
    return copia


def debe_omitir_push(estado_nuevo, estado_prev, ahora):
    if not estado_prev:
        return False
    prev_ts = fecha(estado_prev.get("actualizado"))
    if not prev_ts or (ahora - prev_ts) >= MAX_EDAD_SIN_PUSH:
        return False
    return firma_sin_reloj(estado_nuevo) == firma_sin_reloj(estado_prev)


# ---------- composición ----------

def construir_estado(conf, previo=None, clave="", ahora=None):
    ahora = ahora or datetime.now(timezone.utc)
    lugares, estaciones = conf["lugares"], conf["estacionesMarea"]
    previo = previo or {}
    cache_prev, fuentes_prev = previo.get("_cache", {}), previo.get("fuentes", {})
    fuentes, cache = {}, {}

    def ejecutar_fuente(nombre, fn):
        try:
            return nombre, fn(), {"ok": True, "hora": iso(ahora)}, None
        except Exception as e:  # noqa: BLE001
            return nombre, None, None, e

    def registrar_fallo(nombre, err):
        print(f"ERROR {nombre}: {err}", file=sys.stderr)
        ant = fuentes_prev.get(nombre, {})
        fuentes[nombre] = {"ok": False, "hora": ant.get("hora"), "error": str(err)[:200]}
        cache[nombre] = cache_prev.get(nombre)

    tareas = {}
    with ThreadPoolExecutor(max_workers=5) as pool:
        ant_mareas = fuentes_prev.get("mareas", {})
        if mareas_vigentes(cache_prev.get("mareas"), estaciones, ant_mareas.get("hora"), ahora):
            cache["mareas"] = cache_prev["mareas"]
            fuentes["mareas"] = {"ok": True, "hora": ant_mareas.get("hora"), "cache": True}
            print(f"mareas: {fuentes['mareas']}")
        else:
            tareas["mareas"] = pool.submit(ejecutar_fuente, "mareas", lambda: leer_mareas(estaciones, ahora=ahora))

        tareas["mar"] = pool.submit(
            ejecutar_fuente,
            "mar",
            lambda: open_meteo_agrupado(
                URL_MARINA, lugares, VARS_MAR, {"cell_selection": "sea"}, paso_deg=0.04, ahora=ahora
            ),
        )
        tareas["tiempo"] = pool.submit(
            ejecutar_fuente,
            "tiempo",
            lambda: open_meteo_agrupado(
                URL_TIEMPO,
                lugares,
                VARS_TIEMPO,
                {"past_days": 1, "forecast_days": 4, "daily": "sunrise,sunset"},
                paso_deg=0.03,
                ahora=ahora,
            ),
        )
        tareas["accesos"] = pool.submit(ejecutar_fuente, "accesos", leer_accesos)
        if clave:
            tareas["avisos"] = pool.submit(ejecutar_fuente, "avisos", lambda: leer_avisos(clave, ahora=ahora))

        for nombre, fut in tareas.items():
            _, res, meta, err = fut.result()
            if err is None:
                cache[nombre] = res
                fuentes[nombre] = meta
            else:
                registrar_fallo(nombre, err)
            print(f"{nombre}: {fuentes[nombre]}")

    if clave:
        # la predicción de playas cambia poco: se pide cada 6 horas y secuencialmente para no saturar AEMET
        playas_prev = cache_prev.get("playas") or {}

        def playas():
            res = dict(playas_prev)
            codigos = [l["aemet"] for l in lugares if l.get("aemet")]

            def edad(c):
                p = playas_prev.get(c)
                return fecha(p.get("descargado")) if p and p.get("descargado") else datetime.min.replace(tzinfo=timezone.utc)

            pendientes = [c for c in sorted(codigos, key=edad) if ahora - edad(c) >= REFRESCO_AEMET_PLAYAS]
            for c in pendientes[:MAX_PLAYAS_POR_PASADA]:
                try:
                    res[c] = leer_playa(c, clave, ahora=ahora) or res.get(c)
                except Exception as e:  # noqa: BLE001
                    print(f"  playa {c}: {e}", file=sys.stderr)
                    if "429" in str(e):
                        break
                time.sleep(3)
            return {c: res[c] for c in codigos if res.get(c)}

        _, res, meta, err = ejecutar_fuente("playas", playas)
        if err is None:
            cache["playas"] = res
            fuentes["playas"] = meta
        else:
            registrar_fallo("playas", err)
        print(f"playas: {fuentes['playas']}")
    else:
        for n in ("avisos", "playas"):
            fuentes[n] = {"ok": False, "hora": None, "error": "Falta el secreto AEMET_API_KEY"}
            cache[n] = cache_prev.get(n)

    mareas_raw = cache.get("mareas") or {}
    mareas = {}
    for est in estaciones:
        eid = est["id"]
        if eid in mareas_raw:
            item = dict(mareas_raw[eid])
            if est.get("amp100") is not None:
                item["amp100"] = est["amp100"]
            mareas[eid] = item

    mar = cache.get("mar") or [None] * len(lugares)
    tiempo = cache.get("tiempo") or [None] * len(lugares)
    avisos = cache.get("avisos") or []
    playas = cache.get("playas") or {}
    accesos_raw = cache.get("accesos") or []
    acceso_refs, accesos_estado = accesos_para_lugares(lugares, accesos_raw)

    sol_candidatos = {}
    pares_banner = []
    sal_lugares = []
    for i, l in enumerate(lugares):
        ref = l.get("marea") or min(estaciones, key=lambda e: distancia(l["lat"], l["lon"], e["lat"], e["lon"]))["id"]
        m = mar[i] if i < len(mar) else None
        t_raw = tiempo[i] if i < len(tiempo) else None
        t = None
        if t_raw:
            t = dict(t_raw)
            s_dias = t.pop("_sol", None)
            if s_dias:
                sol_candidatos.setdefault(l["zona"], []).append(s_dias)
        av = avisos_para_lugar(l["lat"], l["lon"], avisos)
        pares_banner.append((l, av))
        item = {
            **{k: l[k] for k in ("id", "nombre", "tipo", "municipio", "zona", "lat", "lon")},
            "marea": ref,
            "webcams": l.get("webcams") or [],
            "mar": m,
            "tiempo": t,
            "aemet": playas.get(l.get("aemet")) if l.get("aemet") else None,
            "tieneAemet": bool(l.get("aemet")),
            "avisoIds": [id_aviso(a) for a in av],
            "accesoIds": acceso_refs[i],
            "bandera": None,
        }
        for opt in ("orientacion", "mareaOptima", "fondo"):
            if opt in l:
                item[opt] = l[opt]
        sal_lugares.append(item)

    sol = {z: lista[len(lista) // 2] for z, lista in sol_candidatos.items() if lista}
    banner = fusionar_banner(pares_banner)
    estado = {
        "actualizado": iso(ahora),
        "fuentes": fuentes,
        "zonas": conf["zonas"],
        "mareas": mareas,
        "sol": sol,
        "avisos": banner,
        "accesos": accesos_estado,
        "lugares": sal_lugares,
    }
    return estado, cache, fuentes


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--salida", default="out")
    ap.add_argument("--previo", default=None)
    ap.add_argument("--solo-si-cambia", action="store_true")
    ap.add_argument("--ahora", default=None, help="Marca temporal ISO UTC opcional (para pruebas)")
    args = ap.parse_args()

    ahora = fecha(args.ahora) if args.ahora else datetime.now(timezone.utc)
    salida = Path(args.salida)
    salida.mkdir(parents=True, exist_ok=True)
    conf = json.loads((RAIZ / "lugares.json").read_text(encoding="utf-8"))

    previo, estado_prev = leer_cache_previo(args.previo)
    clave = os.environ.get("AEMET_API_KEY", "").strip()
    estado, cache, fuentes = construir_estado(conf, previo=previo, clave=clave, ahora=ahora)

    (salida / "estado.json").write_text(
        json.dumps(estado, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    with gzip.open(salida / "cache.json.gz", "wt", encoding="utf-8") as f:
        json.dump({"_cache": cache, "fuentes": fuentes}, f, ensure_ascii=False, separators=(",", ":"))

    if args.solo_si_cambia and debe_omitir_push(estado, estado_prev, ahora):
        (salida / "NO_PUSH").write_text("sin cambios\n", encoding="utf-8")
        print("sin cambios relevantes: se marca NO_PUSH")

    print(f"ok: {len(estado['lugares'])} lugares, {len(estado['mareas'])} estaciones de marea, {len(estado['avisos'])} avisos")


if __name__ == "__main__":
    main()
