# Costa · Asturias

App web instalable (PWA) con mareas, oleaje, tiempo, avisos, accesos por carretera y webcams de 42 playas y puertos de Asturias, por zonas (occidental, central y oriental) y modos de lectura (**Baño**, **Surf** y **Pesca**).

## Arquitectura y funcionamiento

- **`scripts/actualizar.py`** (solo biblioteca estándar de Python 3): descarga en paralelo con `gzip` las mareas del IHM (con caché diaria de 20–24 h), oleaje y tiempo de Open-Meteo (agrupando coordenadas por celda marina/atmosférica), avisos CAP y predicción de playas de AEMET (refresco cada 6 h) e incidencias cercanas en accesos desde `mobilityastur/carretera`. Publica `estado.json` y `cache.json.gz` en la rama `datos` únicamente cuando hay cambios relevantes o cada 55 min (`--solo-si-cambia`).
- **`lugares.json`**: define los 42 puertos y playas (coordenadas, orientación hacia el mar, marea óptima, fondo, estación de marea de referencia, código AEMET si existe y enlaces a webcams públicas).
- **Frontend (`index.html`, `app.css`, `app.js`, `sw.js`)**: PWA sin bundler con tipografías locales `Barlow`/`Barlow Condensed` en `fonts/`, tema oscuro/claro, carga diferida de Leaflet al abrir `#/mapa`, arranque instantáneo desde `localStorage` y Service Worker (*Stale-While-Revalidate* para activos propios y *Network-First* con límite de 4 s para `estado.json`).
- **Esquema estacional**: cada lugar admite el campo opcional `bandera` (`null` fuera de temporada) para integrar en campaña de verano las banderas oficiales y estado de salvamento.
- **Automatización (`.github/workflows/`)**:
  - `datos.yml`: actualización horaria de respaldo y por disparo externo (`workflow_dispatch`). La clave de AEMET va en el secreto del repo `AEMET_API_KEY`.
  - `test.yml`: ejecuta la suite unitaria en cada push/PR.
  - `camaras.yml`: comprueba semanalmente que los enlaces de webcams sigan activos (`scripts/comprobar_camaras.py`).

## Tests

```bash
python3 -m unittest discover -s tests -v
```

Fuentes: Instituto Hidrográfico de la Marina (mareas) · AEMET OpenData (avisos y playas) · Open-Meteo (oleaje, temperatura del agua y tiempo; uso no comercial con atribución) · DGT / Carretera (incidencias en accesos).
