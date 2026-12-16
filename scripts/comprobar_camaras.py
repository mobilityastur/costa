#!/usr/bin/env python3
"""Comprueba que todas las URLs de webcams en lugares.json siguen respondiendo.

Uso: python3 scripts/comprobar_camaras.py
Solo biblioteca estándar. Escribe resumen en GITHUB_STEP_SUMMARY si está definido.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
UA = "Mozilla/5.0 (compatible; mobilityastur-costa-check/1.0; +https://github.com/mobilityastur/costa)"


def comprobar_url(url, timeout=15):
    headers = {"User-Agent": UA, "Accept": "text/html,application/xhtml+xml,*/*"}
    for metodo, extra in (("HEAD", {}), ("GET", {"Range": "bytes=0-1023"})):
        h = {**headers, **extra}
        req = urllib.request.Request(url, headers=h, method=metodo)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.status, None
        except urllib.error.HTTPError as e:
            if metodo == "HEAD" and e.code in (403, 405, 406, 501):
                continue
            return e.code, str(e.reason)
        except Exception as e:  # noqa: BLE001
            return 0, str(e)
    return 0, "sin respuesta"


def main():
    conf = json.loads((RAIZ / "lugares.json").read_text(encoding="utf-8"))
    ultimo_por_host = {}
    resultados = []
    for l in conf.get("lugares", []):
        for cam in l.get("webcams") or []:
            url = cam["url"]
            host = urllib.parse.urlsplit(url).netloc
            prev = ultimo_por_host.get(host)
            if prev is not None:
                falta = 0.4 - (time.monotonic() - prev)
                if falta > 0:
                    time.sleep(falta)
            ultimo_por_host[host] = time.monotonic()
            status, err = comprobar_url(url)
            resultados.append({
                "lugar": l["nombre"],
                "webcam": cam["nombre"],
                "fuente": cam.get("fuente", ""),
                "url": url,
                "status": status,
                "err": err,
                "ok": 200 <= status < 400,
            })

    rotas = [r for r in resultados if r["status"] in (404, 410)]
    fallos = [r for r in resultados if not r["ok"]]
    lineas = [
        f"## Comprobación de webcams ({len(resultados) - len(fallos)}/{len(resultados)} OK)",
        "",
        "| Estado | Lugar | Cámara | Código |",
        "| --- | --- | --- | --- |",
    ]
    for r in resultados:
        icono = "OK" if r["ok"] else ("ROTA" if r["status"] in (404, 410) else "AVISO")
        codigo = str(r["status"]) if r["status"] else (r["err"] or "error")
        lineas.append(f"| {icono} | {r['lugar']} | [{r['webcam']}]({r['url']}) | {codigo} |")

    resumen = "\n".join(lineas) + "\n"
    print(resumen)
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as f:
            f.write(resumen)

    if rotas or (resultados and len(fallos) / len(resultados) > 0.2):
        print(
            f"ERROR: {len(rotas)} URLs 404/410, {len(fallos)} fallos totales de {len(resultados)}",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
