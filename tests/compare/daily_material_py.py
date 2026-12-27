"""
比べるテスト（tests/compare/daily-material.test.ts）の Python 側: 設定ファイルから撮像依頼の保存先・画像カタログを選ぶところ
（mikage/core/config.py と core/request/day_material.py の store_of・catalog_of）と、材料の項目の形（satellite_json・outage_json・
clouds_json・names_json・material_settings・material_text・stamp）。
"""
import json
import math
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from dataclasses import replace  # noqa: E402

from mikage.core.config import parse_config  # noqa: E402
from mikage.core.plan.names import SatelliteNames  # noqa: E402
from mikage.core.plan.outages import Outage  # noqa: E402
from mikage.core.plan.weather import CloudForecasts, CloudSeries  # noqa: E402
from mikage.core.request import day_material as m  # noqa: E402

from request_py import sat_of  # noqa: E402

ROLES = ("id", "acquired", "registered", "systemRegistered", "sensor", "angle", "azimuth")


def store(s):
    # 表の URL がないときの列名は使わない（ページは空にする）。
    given = {"historyFields": (s.history, s.history_fields), "shotFields": (s.shots, s.shot_fields), "quotaFields": (s.quotas, s.quota_fields),
             "shareFields": (s.quota_shares, s.quota_share_fields), "groupFields": (s.groups, s.group_fields)}
    return {"label": s.label, "url": s.url, "history": s.history, "shots": s.shots, "quotas": s.quotas, "shares": s.quota_shares, "groups": s.groups,
            "fields": s.fields, **{k: fields if url else {} for k, (url, fields) in given.items()},
            "catalog": s.catalog, "lookAheadDays": s.look_ahead_days, "sameGeometry": s.same_geometry}


def catalog(c):
    return c and {"label": c.label, "url": c.url, "where": c.where, "fields": {k: v for k, v in c.fields.items() if k in ROLES}}


def config(raw):
    c, _problems = parse_config(json.loads(json.dumps(raw)))
    stores = list(c.request_stores or [])
    return {"stores": [store(s) for s in stores], "catalogs": [catalog(x) for x in c.image_catalogs], "of": [catalog(m.catalog_of(c, s)) for s in stores],
            "settings": m.material_settings(raw)}


def outage(d):
    return Outage(**{**d, "closed": frozenset((up, side) for up, side in d["closed"])})


def items(case):
    sat = replace(sat_of(case["sat"]), primary=case["sat"].get("primary"), kind=case["sat"].get("kind"), outages=tuple(outage(o) for o in case["outages"]))
    clouds = CloudForecasts({k: CloudSeries(v["times"], [math.nan if x is None else x for x in v["cover"]]) for k, v in case["clouds"].items()})
    clouds.issued = math.nan if case["issued"] is None else case["issued"]
    names = SatelliteNames.of(case["names"], case["kinds"])
    return {"sat": m.satellite_json(sat), "outages": [m.outage_json(outage(o)) for o in case["outages"]], "clouds": m.clouds_json(clouds),
            "names": m.names_json(names), **m.name_kinds_json(names)}


if __name__ == "__main__":
    given = json.load(sys.stdin)
    texts = [m.material_text(v) for v in given["texts"]]
    json.dump({"configs": [config(v) for v in given["configs"]], "items": [items(v) for v in given["items"]], "texts": [[t, m.stamp(t)] for t in texts],
               "kind": m.KIND, "version": m.VERSION, "file": m.MATERIAL_FILE, "keys": list(m.SETTINGS_KEYS)}, sys.stdout, ensure_ascii=False)
