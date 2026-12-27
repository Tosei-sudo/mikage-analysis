"""
比べるテスト（tests/compare/map-settings.test.ts）の Python 側: 設定ファイルの baseMaps・defaultBaseMap（mikage/core/basemaps.py）と
dem（mikage/core/geo_fix.py の dem_settings_of）の読み方、相対 URL の開き方、スタイルの PMTiles の読み先を返す。
"""
import json
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from mikage.core.basemaps import base_map_type, resolve_url, style_tiles  # noqa: E402
from mikage.core.config import parse_config  # noqa: E402
from mikage.core.geo_fix import dem_settings_of  # noqa: E402


def maps(raw):
    config, problems = parse_config(raw)
    said = [p for p in problems if p.startswith(("baseMaps", "defaultBaseMap"))]
    return {"list": [{"id": b.id, "label": b.label, "type": b.type, "url": b.url, "attributions": b.attributions, "maxZoom": b.max_zoom, "style": b.style}
                     for b in config.base_maps], "initial": config.default_base_map, "problems": said}


def dem(value):
    d = dem_settings_of(value, [])
    return d and {"url": d.url, "file": d.file, "renderingRule": d.rendering_rule, "mosaicRule": d.mosaic_rule}


if __name__ == "__main__":
    g = json.load(sys.stdin)
    json.dump({"maps": [maps(v) for v in g["maps"]], "types": [base_map_type(u) for u in g["urls"]], "resolved": [resolve_url(u, b) for u, b in g["relative"]],
               "tiles": [style_tiles({"sources": {"v": {"type": "vector", **s}}}, "https://x.jp/styles/std.json") for s in g["sources"]], "dems": [dem(v) for v in g["dems"]]},
              sys.stdout, ensure_ascii=False)
