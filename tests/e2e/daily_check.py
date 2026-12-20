"""
日次の計算の材料の e2e（tests/e2e/daily-material.test.ts）: ページが作った材料（src/daily）と、MIKAGE が同じ模擬サーバーを
同じ日・同じ時刻・同じ保存先で読んで作った材料（mikage.core.request.day_material.read_material。単独の MIKAGE の窓口と同じ
まわり: 雲量予報は取らない）を、Web ツールと同じ計算（mikage.core.request.day_tool.compute）に通して返す。
ページの読み方が MIKAGE と同じなら、ページの材料に足りない読み込み（misses）はなく、表示（view）は同じになる。
読んだもの（reads）の違い（片方にしかない問い合わせ・件数の違い）も返す。入力は標準入力の JSON {config, material}、答えは標準出力。
"""
import json
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from dataclasses import replace  # noqa: E402
from datetime import date  # noqa: E402

from mikage.core.config import load_jsonc, read_config_file  # noqa: E402
from mikage.core.esri import EsriClient  # noqa: E402
from mikage.core.job_tools import url_transport  # noqa: E402
from mikage.core.plan.api import load_outages, load_satellite_names, load_satellites, load_sensor_modes, with_modes  # noqa: E402
from mikage.core.request.day_material import ask_key, catalog_of, material_text, query_key, read_material, stamp, store_of  # noqa: E402
from mikage.core.request.day_tool import compute  # noqa: E402
from mikage.core.request.repository import ScheduleRepository  # noqa: E402


def mikage_material(path: str, page: dict) -> dict:
    with open(path, encoding="utf-8-sig") as f:
        settings = load_jsonc(f.read())
    config, _problems = read_config_file(path)
    store = store_of(config, page["store"])
    client = EsriClient(url_transport())
    sats, _ = load_satellites(client, config.satellite_catalogs[0])
    modes, _ = load_sensor_modes(client, list(config.sensor_catalogs or []))
    sats = with_modes(sats, modes)
    names, _ = load_satellite_names(client, list(config.satellite_aliases or []))
    sats = [replace(x, aliases=tuple(sorted(names.expand(x.name, x.id)))) for x in sats] if names else sats
    source = config.satellite_outages

    def outages(client_, cancelled):
        return (load_outages(client_, source, None, cancelled), "") if source is not None else ([], "")

    return read_material(ScheduleRepository(client, store, None), list(config.request_exports or []), sats,
                         date.fromisoformat(page["day"]), float(page["now"]), settings=settings, target=page.get("target"),
                         forecast=config.cloud_forecast, fetch=None, read_outages=outages,
                         satellite_names=lambda client_, cancelled: names, catalog=catalog_of(config, store)).material


def keyed(material: dict) -> dict:
    out = {}
    for a in (material.get("reads") or {}).get("answers") or []:
        if a.get("op") == "query":
            k = query_key(a["url"], a.get("where"), a.get("outFields"), bool(a.get("geometry")), a.get("extra") or {})
            out[k] = ("error", a["error"].get("message")) if "error" in a else ("features", len(a.get("features") or []))
        else:
            k = ask_key(a["url"], a.get("params") or {})
            out[k] = ("error", a["error"].get("message")) if "error" in a else ("answer", len((a.get("answer") or {}).get("features") or []))
    return out


def main() -> None:
    ask = json.load(sys.stdin)
    page = ask["material"]
    mine = mikage_material(ask["config"], page)
    out: dict = {}
    for who, material in (("mikage", mine), ("page", page)):
        text = material_text(material)
        result = compute(json.loads(text), material_stamp=stamp(text))
        out[who] = {"view": result["view"], "misses": result["misses"]}
    a, b = keyed(mine), keyed(page)
    out["onlyMikage"] = sorted(k for k in a if k not in b)
    out["onlyPage"] = sorted(k for k in b if k not in a)
    out["differ"] = sorted(f"{k} → MIKAGE {a[k]} / ページ {b[k]}" for k in a if k in b and a[k] != b[k])
    out["layers"] = {"mikage": sorted(x["url"] for x in mine["reads"]["layers"]), "page": sorted(x["url"] for x in page["reads"]["layers"])}
    json.dump(out, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
