import gzip
import io
import json
import tarfile
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import sys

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
        est_set = set(est_ids)

        ids = []
        for l in conf["lugares"]:
            ids.append(l["id"])
            self.assertIn(l["zona"], zonas_validas, l["id"])
            self.assertIn(l["tipo"], ("playa", "puerto"), l["id"])
            self.assertTrue(43.3 <= l["lat"] <= 43.7, l["id"])
            self.assertTrue(-7.2 <= l["lon"] <= -4.4, l["id"])
            if "marea" in l:
                self.assertIn(l["marea"], est_set, l["id"])
            for cam in l.get("webcams") or []:
                self.assertTrue(cam["url"].startswith("https://"), cam["url"])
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

        # Salinas (43.58, -5.96) está dentro del polígono occidental y a 0.01° del oriental
        av_salinas = actualizar.avisos_para_lugar(43.58, -5.96, avisos)
        self.assertEqual(len(av_salinas), 1)
        self.assertEqual(av_salinas[0]["zona"], "633301C")

        # Gijón (43.544, -5.654) está en oriental
        av_gijon = actualizar.avisos_para_lugar(43.544, -5.654, avisos)
        self.assertEqual(len(av_gijon), 1)
        self.assertEqual(av_gijon[0]["zona"], "633302C")

        banner = actualizar.fusionar_banner([
            {"zona": "occidental", "avisos": actualizar.avisos_para_lugar(43.5562, -7.004, avisos)},
            {"zona": "central", "avisos": av_salinas},
            {"zona": "central", "avisos": av_gijon},
            {"zona": "oriental", "avisos": actualizar.avisos_para_lugar(43.533, -5.378, avisos)},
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

    def test_mareas_vigentes_hit_y_miss(self):
        ahora = datetime(2026, 12, 16, 11, 30, tzinfo=timezone.utc)
        ests = [{"id": "6", "nombre": "Gijón", "lat": 43.55, "lon": -5.69}]
        mareas = self._mareas_ejemplo(ahora)

        self.assertTrue(actualizar.mareas_vigentes(mareas, ests, "2026-12-16T06:00:00Z", ahora))
        # Otro día pero < 20h y con cobertura >= 6 días
        self.assertTrue(actualizar.mareas_vigentes(mareas, ests, "2026-12-15T20:00:00Z", ahora))
        # > 20h y otro día
        self.assertFalse(actualizar.mareas_vigentes(mareas, ests, "2026-12-15T10:00:00Z", ahora))
        # Falta una estación
        self.assertFalse(actualizar.mareas_vigentes(
            mareas, ests + [{"id": "5", "nombre": "Ribadesella", "lat": 43.46, "lon": -5.06}],
            "2026-12-16T06:00:00Z", ahora,
        ))

    def test_open_meteo_agrupado_deduplica_celdas(self):
        ahora = datetime(2026, 12, 16, 11, 30, tzinfo=timezone.utc)
        conf = json.loads((RAIZ / "lugares.json").read_text(encoding="utf-8"))
        lugares = conf["lugares"]
        horas = [(ahora.replace(minute=0, second=0, microsecond=0) + timedelta(hours=h)).strftime("%Y-%m-%dT%H:00")
                 for h in range(80)]
        llamadas = []

        def fake_open_meteo(url, reps, variables, extra=None):
            llamadas.append(len(reps))
            return [
                {"hourly": {"time": horas, **{v: [round(1.0 + i * 0.1, 1)] * len(horas) for v in variables}}}
                for i, _ in enumerate(reps)
            ]

        with patch.object(actualizar, "open_meteo", side_effect=fake_open_meteo):
            res = actualizar.open_meteo_agrupado(
                actualizar.URL_MARINA, lugares, actualizar.VARS_MAR, paso_deg=0.04, ahora=ahora
            )

        self.assertEqual(len(res), len(lugares))
        self.assertEqual(len(llamadas), 1)
        self.assertLess(llamadas[0], len(lugares))
        by_id = {l["id"]: res[i] for i, l in enumerate(lugares)}
        self.assertEqual(by_id["tapia"]["wave_height"], by_id["anguileiro"]["wave_height"])

    def test_solo_si_cambia_y_cache_gz_y_legado(self):
        ahora = datetime(2026, 12, 16, 12, 0, tzinfo=timezone.utc)
        conf = {
            "zonas": [{"id": "central", "nombre": "Central"}],
            "estacionesMarea": [{"id": "6", "nombre": "Gijón", "lat": 43.558, "lon": -5.698}],
            "lugares": [{
                "id": "gijon", "nombre": "Puerto de Gijón", "tipo": "puerto",
                "municipio": "Gijón", "zona": "central", "lat": 43.5455, "lon": -5.664, "marea": "6",
            }],
        }
        mareas = self._mareas_ejemplo(ahora)
        horas = [(ahora.replace(minute=0, second=0, microsecond=0) + timedelta(hours=h)).strftime("%Y-%m-%dT%H:00")
                 for h in range(80)]
        mock_mar = [{"hourly": {"time": horas, **{v: [1.5] * len(horas) for v in actualizar.VARS_MAR}}}]
        mock_tie = [{"hourly": {"time": horas, **{v: [15.0] * len(horas) for v in actualizar.VARS_TIEMPO}}}]

        with patch.object(actualizar, "leer_mareas", return_value=mareas), \
             patch.object(actualizar, "open_meteo", side_effect=[mock_mar, mock_tie]):
            e1, c1, f1 = actualizar.construir_estado(conf, previo={}, clave="", ahora=ahora)

        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)
            # Legado cache.json sin comprimir
            (p / "cache.json").write_text(json.dumps({"_cache": c1, "fuentes": f1}), encoding="utf-8")
            (p / "estado.json").write_text(json.dumps(e1), encoding="utf-8")
            prev_leg, est_prev = actualizar.leer_cache_previo(p)
            self.assertIn("mareas", prev_leg["_cache"])
            self.assertEqual(est_prev["actualizado"], actualizar.iso(ahora))

            # Nuevo cache.json.gz tiene prioridad
            (p / "cache.json").unlink()
            with gzip.open(p / "cache.json.gz", "wt", encoding="utf-8") as gz:
                json.dump({"_cache": c1, "fuentes": f1}, gz)
            prev_gz, _ = actualizar.leer_cache_previo(p)
            self.assertIn("mareas", prev_gz["_cache"])

            # 30 min después, mismos datos, caché de mareas: debe omitir push
            ahora2 = ahora + timedelta(minutes=30)
            with patch.object(actualizar, "leer_mareas", side_effect=AssertionError("No debe llamar IHM")), \
                 patch.object(actualizar, "open_meteo", side_effect=[mock_mar, mock_tie]):
                e2, _, _ = actualizar.construir_estado(conf, previo=prev_gz, clave="", ahora=ahora2)
            self.assertTrue(e2["fuentes"]["mareas"].get("cache"))
            self.assertTrue(actualizar.debe_omitir_push(e2, est_prev, ahora2))

            # A los 60 min (>= 55 min), aunque no cambie nada, sí publica para mantener frescura
            self.assertFalse(actualizar.debe_omitir_push(e2, est_prev, ahora + timedelta(minutes=60)))


if __name__ == "__main__":
    unittest.main()
