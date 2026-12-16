import gzip
import io
import json
import sys
import tarfile
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

RAIZ = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RAIZ / "scripts"))

import actualizar  # noqa: E402


def hacer_cap(area_desc, zona_code, poly, onset, expires, nivel="amarillo", fen="fenomenos_costeros;Costeros", msg_type="Alert"):
    return f"""<?xml version="1.0" encoding="UTF-8"?>
<alert xmlns="urn:oasis:names:tc:emergency:cap:1.2">
  <msgType>{msg_type}</msgType>
  <info>
    <language>es-ES</language>
    <event>Aviso de {fen} de nivel {nivel}</event>
    <effective>{onset}</effective>
    <onset>{onset}</onset>
    <expires>{expires}</expires>
    <description>Mar combinado del noroeste de 4 a 5 m.</description>
    <parameter><valueName>AEMET-Meteoalerta nivel</valueName><value>{nivel}</value></parameter>
    <parameter><valueName>AEMET-Meteoalerta fenomeno</valueName><value>{fen}</value></parameter>
    <area>
      <areaDesc>{area_desc}</areaDesc>
      <polygon>{poly}</polygon>
      <geocode><valueName>AEMET-Meteoalerta zona</valueName><value>{zona_code}</value></geocode>
    </area>
  </info>
  <info>
    <language>en-GB</language>
    <event>Coastal warning</event>
    <expires>{expires}</expires>
    <parameter><valueName>AEMET-Meteoalerta nivel</valueName><value>{nivel}</value></parameter>
    <area><areaDesc>{area_desc}</areaDesc><polygon>{poly}</polygon></area>
  </info>
</alert>""".encode("utf-8")


def hacer_tar(archivos):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for nombre, contenido in archivos.items():
            info = tarfile.TarInfo(name=nombre)
            info.size = len(contenido)
            tar.addfile(info, io.BytesIO(contenido))
    return buf.getvalue()


class TestLugaresJson(unittest.TestCase):
    def test_esquema_lugares_valido(self):
        conf = json.loads((RAIZ / "lugares.json").read_text(encoding="utf-8"))
        zonas_validas = {z["id"] for z in conf["zonas"]}
        est_ids = [e["id"] for e in conf["estacionesMarea"]]
        self.assertEqual(len(est_ids), len(set(est_ids)), "IDs de estación duplicados")
        for e in conf["estacionesMarea"]:
            self.assertIsInstance(e.get("amp100"), (int, float), e["id"])
        est_set = set(est_ids)

        self.assertEqual(len(conf["lugares"]), 42)
        ids = []
        for l in conf["lugares"]:
            ids.append(l["id"])
            self.assertIn(l["zona"], zonas_validas, l["id"])
            self.assertIn(l["tipo"], ("playa", "puerto"), l["id"])
            self.assertTrue(43.3 <= l["lat"] <= 43.7, l["id"])
            self.assertTrue(-7.2 <= l["lon"] <= -4.4, l["id"])
            self.assertIsInstance(l.get("orientacion"), int, l["id"])
            self.assertTrue(0 <= l["orientacion"] < 360, l["id"])
            self.assertTrue(l.get("mareaOptima"), l["id"])
            self.assertTrue(l.get("fondo"), l["id"])
            if "marea" in l:
                self.assertIn(l["marea"], est_set, l["id"])
            cams = l.get("webcams") or []
            self.assertIsInstance(cams, list, f"{l['id']} webcams inválidas")
            for cam in cams:
                self.assertTrue(cam["url"].startswith("https://"), cam["url"])
                self.assertNotIn("camaramar.com", cam["url"], cam["url"])
                self.assertTrue(cam.get("nombre"))
                self.assertTrue(cam.get("fuente"))
        self.assertEqual(len(ids), len(set(ids)), "IDs de lugares duplicados")


class TestAvisosCapYLimites(unittest.TestCase):
    def test_leer_cap_y_cancel_y_caducado(self):
        ahora = datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc)
        xml_ok = hacer_cap(
            "Costa - Litoral occidental asturiano",
            "633301C",
            "43.50,-7.10 43.65,-7.10 43.65,-5.95 43.50,-5.95",
            "2026-12-16T10:00:00Z",
            "2026-12-16T20:00:00Z",
        )
        res = actualizar.leer_cap(xml_ok, ahora=ahora)
        self.assertEqual(len(res), 1)
        self.assertEqual(res[0]["fenomeno"], "Costeros")
        self.assertTrue(res[0]["ahora"])

        xml_cancel = hacer_cap(
            "Costa", "633301C", "43.50,-7.10 43.65,-7.10 43.65,-5.95 43.50,-5.95",
            "2026-12-16T10:00:00Z", "2026-12-16T20:00:00Z", msg_type="Cancel",
        )
        self.assertEqual(actualizar.leer_cap(xml_cancel, ahora=ahora), [])

        xml_cad = hacer_cap(
            "Costa", "633301C", "43.50,-7.10 43.65,-7.10 43.65,-5.95 43.50,-5.95",
            "2026-12-15T10:00:00Z", "2026-12-16T11:00:00Z",
        )
        self.assertEqual(actualizar.leer_cap(xml_cad, ahora=ahora), [])

    def test_leer_avisos_une_tramos_seguidos(self):
        ahora = datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc)
        tar = hacer_tar({
            "a1.xml": hacer_cap(
                "Costa - Litoral occidental asturiano",
                "633301C",
                "43.50,-7.10 43.65,-7.10 43.65,-5.95 43.50,-5.95",
                "2026-12-16T10:00:00Z",
                "2026-12-16T18:00:00Z",
            ),
            "a2.xml": hacer_cap(
                "Costa - Litoral occidental asturiano",
                "633301C",
                "43.50,-7.10 43.65,-7.10 43.65,-5.95 43.50,-5.95",
                "2026-12-16T18:00:00Z",
                "2026-12-17T06:00:00Z",
            ),
        })
        with patch.object(actualizar, "aemet", return_value=tar):
            res = actualizar.leer_avisos("clave", ahora=ahora)
        self.assertEqual(len(res), 1)
        self.assertEqual(res[0]["inicio"], "2026-12-16T10:00:00Z")
        self.assertEqual(res[0]["fin"], "2026-12-17T06:00:00Z")

    def test_deduplicacion_en_borde_salinas_y_banner(self):
        ahora = datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc)
        tar = hacer_tar({
            "occ.xml": hacer_cap(
                "Costa - Litoral occidental asturiano",
                "633301C",
                "43.50,-7.10 43.65,-7.10 43.65,-5.95 43.50,-5.95",
                "2026-12-18T05:00:00Z",
                "2026-12-18T22:59:59Z",
            ),
            "ori.xml": hacer_cap(
                "Costa - Litoral oriental asturiano",
                "633302C",
                "43.40,-5.95 43.65,-5.95 43.65,-4.50 43.40,-4.50",
                "2026-12-18T05:00:00Z",
                "2026-12-18T22:59:59Z",
            ),
        })
        with patch.object(actualizar, "aemet", return_value=tar):
            avisos = actualizar.leer_avisos("clave", ahora=ahora)

        av_salinas = actualizar.avisos_para_lugar(43.58, -5.96, avisos)
        self.assertEqual(len(av_salinas), 1)
        self.assertEqual(av_salinas[0]["zona"], "633301C")

        av_gijon = actualizar.avisos_para_lugar(43.544, -5.654, avisos)
        self.assertEqual(len(av_gijon), 1)
        self.assertEqual(av_gijon[0]["zona"], "633302C")

        banner = actualizar.fusionar_banner([
            ({"zona": "occidental"}, actualizar.avisos_para_lugar(43.5562, -7.004, avisos)),
            ({"zona": "central"}, av_salinas),
            ({"zona": "central"}, av_gijon),
            ({"zona": "oriental"}, actualizar.avisos_para_lugar(43.533, -5.378, avisos)),
        ])
        self.assertEqual(len(banner), 1)
        self.assertEqual(banner[0]["zonas"], ["occidental", "central", "oriental"])
        self.assertEqual(banner[0]["zonaNombre"], "Litoral occidental y oriental asturiano")
        self.assertTrue(banner[0]["id"])


class TestCacheYAgrupacion(unittest.TestCase):
    def _mareas_ejemplo(self, ahora):
        ext = []
        t = ahora - timedelta(hours=18)
        while t <= ahora + timedelta(days=7):
            ext.append({"t": actualizar.iso(t), "h": 3.8 if len(ext) % 2 == 0 else 0.7,
                        "tipo": "pleamar" if len(ext) % 2 == 0 else "bajamar"})
            t += timedelta(hours=6, minutes=12)
        return {"6": {"id": "6", "nombre": "Gijón", "extremos": ext}}

    def _horas_con_pasado(self, ahora):
        inicio_ayer = (ahora - timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
        return [(inicio_ayer + timedelta(hours=h)).strftime("%Y-%m-%dT%H:00") for h in range(120)]

    def test_mareas_vigentes_hit_y_miss(self):
        ahora = datetime(2026, 12, 16, 11, 30, tzinfo=timezone.utc)
        ests = [{"id": "6", "nombre": "Gijón", "lat": 43.55, "lon": -5.69, "amp100": 3.95}]
        mareas = self._mareas_ejemplo(ahora)

        self.assertTrue(actualizar.mareas_vigentes(mareas, ests, "2026-12-16T06:00:00Z", ahora))
        self.assertTrue(actualizar.mareas_vigentes(mareas, ests, "2026-12-15T20:00:00Z", ahora))
        self.assertFalse(actualizar.mareas_vigentes(mareas, ests, "2026-12-15T10:00:00Z", ahora))
        self.assertFalse(actualizar.mareas_vigentes(
            mareas, ests + [{"id": "5", "nombre": "Ribadesella", "lat": 43.46, "lon": -5.06}],
            "2026-12-16T06:00:00Z", ahora,
        ))

    def test_open_meteo_agrupado_y_series_enriquecidas(self):
        ahora = datetime(2026, 12, 16, 11, 30, tzinfo=timezone.utc)
        conf = json.loads((RAIZ / "lugares.json").read_text(encoding="utf-8"))
        lugares = conf["lugares"]
        horas = self._horas_con_pasado(ahora)
        llamadas = []

        def fake_open_meteo(url, reps, variables, extra=None):
            llamadas.append(len(reps))
            out = []
            for i, _ in enumerate(reps):
                h_map = {v: [round(1.0 + i * 0.1, 1)] * len(horas) for v in variables}
                if "pressure_msl" in variables:
                    h_map["pressure_msl"] = [1015.0 + idx * 0.5 for idx in range(len(horas))]
                item = {"hourly": {"time": horas, **h_map}}
                if (extra or {}).get("daily"):
                    item["daily"] = {
                        "time": ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"],
                        "sunrise": ["2026-12-15T07:50", "2026-12-16T07:51", "2026-12-17T07:52", "2026-12-18T07:53"],
                        "sunset": ["2026-12-15T16:48", "2026-12-16T16:48", "2026-12-17T16:49", "2026-12-18T16:49"],
                    }
                out.append(item)
            return out

        with patch.object(actualizar, "open_meteo", side_effect=fake_open_meteo):
            res_mar = actualizar.open_meteo_agrupado(
                actualizar.URL_MARINA, lugares, actualizar.VARS_MAR, paso_deg=0.04, ahora=ahora
            )
            res_tie = actualizar.open_meteo_agrupado(
                actualizar.URL_TIEMPO, lugares, actualizar.VARS_TIEMPO,
                {"past_days": 1, "forecast_days": 4, "daily": "sunrise,sunset"}, paso_deg=0.03, ahora=ahora,
            )

        self.assertEqual(len(res_mar), len(lugares))
        self.assertLess(llamadas[0], len(lugares))
        by_id = {l["id"]: res_mar[i] for i, l in enumerate(lugares)}
        self.assertEqual(by_id["tapia"]["wave_height"], by_id["anguileiro"]["wave_height"])
        self.assertEqual(len(by_id["tapia"]["sea_surface_temperature"]), 1)
        self.assertEqual(res_tie[0]["presionCambio3h"], 1.5)
        self.assertEqual(len(res_tie[0]["_sol"]), 3)
        self.assertEqual(res_tie[0]["_sol"][0]["dia"], "2026-12-16")

    def test_construir_estado_campos_nuevos_y_solo_si_cambia(self):
        ahora = datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc)
        conf = {
            "zonas": [{"id": "central", "nombre": "Central"}],
            "estacionesMarea": [{"id": "6", "nombre": "Gijón", "lat": 43.558, "lon": -5.698, "amp100": 3.95}],
            "lugares": [{
                "id": "gijon", "nombre": "Puerto de Gijón", "tipo": "puerto",
                "municipio": "Gijón", "zona": "central", "lat": 43.5455, "lon": -5.664, "marea": "6",
                "orientacion": 355, "mareaOptima": "todas", "fondo": "puerto",
            }],
        }
        mareas = self._mareas_ejemplo(ahora)
        horas = self._horas_con_pasado(ahora)
        mock_mar = [{"hourly": {"time": horas, **{v: [1.5] * len(horas) for v in actualizar.VARS_MAR}}}]
        mock_tie = [{
            "hourly": {"time": horas, **{v: [1012.0 if v == "pressure_msl" else 15.0] * len(horas) for v in actualizar.VARS_TIEMPO}},
            "daily": {
                "time": ["2026-12-16", "2026-12-17", "2026-12-18"],
                "sunrise": ["2026-12-16T07:51", "2026-12-17T07:52", "2026-12-18T07:53"],
                "sunset": ["2026-12-16T16:48", "2026-12-17T16:49", "2026-12-18T16:49"],
            },
        }]

        with patch.object(actualizar, "leer_mareas", return_value=mareas), \
             patch.object(actualizar, "open_meteo", side_effect=lambda url, *a, **kw: mock_mar if url == actualizar.URL_MARINA else mock_tie), \
             patch.object(actualizar, "leer_accesos", return_value=[]):
            e1, c1, f1 = actualizar.construir_estado(conf, previo={}, clave="", ahora=ahora)

        self.assertEqual(e1["mareas"]["6"]["amp100"], 3.95)
        self.assertIn("central", e1["sol"])
        self.assertEqual(e1["accesos"], [])
        lug = e1["lugares"][0]
        self.assertEqual(lug["orientacion"], 355)
        self.assertIn("avisoIds", lug)
        self.assertNotIn("avisos", lug)
        self.assertNotIn("_sol", lug["tiempo"])
        self.assertEqual(lug["accesoIds"], [])
        self.assertIsNone(lug["bandera"])
        self.assertEqual(len(lug["mar"]["sea_surface_temperature"]), 1)

        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)
            with gzip.open(p / "cache.json.gz", "wt", encoding="utf-8") as gz:
                json.dump({"_cache": c1, "fuentes": f1}, gz)
            (p / "estado.json").write_text(json.dumps(e1), encoding="utf-8")
            prev_gz, est_prev = actualizar.leer_cache_previo(p)

            ahora2 = ahora + timedelta(minutes=30)
            with patch.object(actualizar, "leer_mareas", side_effect=AssertionError("No debe llamar IHM")), \
                 patch.object(actualizar, "open_meteo", side_effect=lambda url, *a, **kw: mock_mar if url == actualizar.URL_MARINA else mock_tie), \
                 patch.object(actualizar, "leer_accesos", return_value=[]):
                e2, _, _ = actualizar.construir_estado(conf, previo=prev_gz, clave="", ahora=ahora2)
            self.assertTrue(e2["fuentes"]["mareas"].get("cache"))
            self.assertEqual(e2["mareas"]["6"]["amp100"], 3.95)
            self.assertTrue(actualizar.debe_omitir_push(e2, est_prev, ahora2))
            self.assertFalse(actualizar.debe_omitir_push(e2, est_prev, ahora + timedelta(minutes=60)))

        with tempfile.TemporaryDirectory() as tmp_mig:
            pm = Path(tmp_mig)
            (pm / "cache.json.gz").write_bytes(b"")
            (pm / "cache.json").write_text(json.dumps({"_cache": c1, "fuentes": f1}), encoding="utf-8")
            prev_mig, _ = actualizar.leer_cache_previo(pm)
            self.assertIn("mareas", prev_mig.get("_cache", {}))

    def test_accesos_carretera_filtrado_distancia_y_aislamiento_fallo(self):
        ahora = datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc)
        carretera_payload = {
            "zonas": [
                {
                    "id": "a8-oriente",
                    "incidencias": [
                        {"id": "1", "nivel": 2, "categoria": "accidente", "titulo": "Accidente", "detalle": "km 385 · Gijón", "via": "A-8", "lat": 43.52, "lon": -5.66},
                        {"id": "2", "nivel": 1, "categoria": "obras", "titulo": "Obras leves", "detalle": "km 380", "via": "A-8", "lat": 43.52, "lon": -5.65},
                        {"id": "3", "nivel": 2, "categoria": "corte", "titulo": "Carretera cortada", "detalle": "Pajares", "via": "N-630", "lat": 42.99, "lon": -5.76},
                    ],
                },
                {
                    "id": "a66",
                    "incidencias": [
                        {"id": "1", "nivel": 2, "categoria": "accidente", "titulo": "Accidente", "detalle": "km 385 · Gijón", "via": "A-8", "lat": 43.52, "lon": -5.66},
                    ],
                },
            ]
        }
        with patch.object(actualizar, "json_url", return_value=carretera_payload):
            incs = actualizar.leer_accesos()
        # Se descarta la obra nivel 1 y se deduplica el id="1"
        self.assertEqual({i["id"] for i in incs}, {"1", "3"})

        conf = {
            "zonas": [{"id": "central", "nombre": "Central"}],
            "estacionesMarea": [{"id": "6", "nombre": "Gijón", "lat": 43.558, "lon": -5.698, "amp100": 3.95}],
            "lugares": [{
                "id": "san-lorenzo", "nombre": "Playa de San Lorenzo", "tipo": "playa",
                "municipio": "Gijón", "zona": "central", "lat": 43.544, "lon": -5.654, "marea": "6",
            }],
        }
        mareas = self._mareas_ejemplo(ahora)
        horas = self._horas_con_pasado(ahora)
        mock_mar = [{"hourly": {"time": horas, **{v: [1.5] * len(horas) for v in actualizar.VARS_MAR}}}]
        mock_tie = [{"hourly": {"time": horas, **{v: [15.0] * len(horas) for v in actualizar.VARS_TIEMPO}}}]

        with patch.object(actualizar, "leer_mareas", return_value=mareas), \
             patch.object(actualizar, "open_meteo", side_effect=lambda url, *a, **kw: mock_mar if url == actualizar.URL_MARINA else mock_tie), \
             patch.object(actualizar, "leer_accesos", return_value=incs):
            est, _, _ = actualizar.construir_estado(conf, previo={}, clave="", ahora=ahora)
        # Solo entra id="1" (~2.7 km de San Lorenzo); id="3" (Pajares, >60 km) queda fuera
        self.assertEqual([a["id"] for a in est["accesos"]], ["1"])
        self.assertEqual([r["id"] for r in est["lugares"][0]["accesoIds"]], ["1"])

        # Si falla leer_accesos, no rompe mareas/mar/tiempo
        with patch.object(actualizar, "leer_mareas", return_value=mareas), \
             patch.object(actualizar, "open_meteo", side_effect=lambda url, *a, **kw: mock_mar if url == actualizar.URL_MARINA else mock_tie), \
             patch.object(actualizar, "leer_accesos", side_effect=RuntimeError("timeout carretera")):
            est_err, _, _ = actualizar.construir_estado(conf, previo={}, clave="", ahora=ahora)
        self.assertFalse(est_err["fuentes"]["accesos"]["ok"])
        self.assertTrue(est_err["fuentes"]["mar"]["ok"])
        self.assertEqual(est_err["accesos"], [])


if __name__ == "__main__":
    unittest.main()

