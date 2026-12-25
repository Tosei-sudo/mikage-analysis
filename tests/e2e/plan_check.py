"""
撮像の機会の e2e（tests/e2e/plan-views.test.ts）: 模擬サーバーの衛星カタログ・センサーカタログ・別名・障害情報を MIKAGE が
撮像計画のドックと同じに読み（mikage.core.plan）、ページと同じ条件・同じ時刻で計算した撮像の機会（衛星・モード・時刻）を返す。
地上局の表から、画像カタログに登録される見込みも。
ページが同じ表を自分で読んで（src/orbit/load.ts）同じ答えになるかを見る。"pass" があれば衛星パスの一覧の行（1 機 1 つ・時点の前後）、"sky" があれば天空図の窓口の答え。
入力は標準入力の JSON、答えは標準出力。
"""
import json
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from dataclasses import replace  # noqa: E402

from mikage.core.config import read_config_file  # noqa: E402
from mikage.core.esri import EsriClient  # noqa: E402
from mikage.core.job_tools import url_transport  # noqa: E402
from mikage.core.plan.access import PlanOptions, PlanTarget, plan_access  # noqa: E402
from mikage.core.plan.catalogs import load_satellites, load_sensor_modes  # noqa: E402
from mikage.core.plan.delivery import add_deliveries  # noqa: E402
from mikage.core.plan.kinds import set_kinds  # noqa: E402
from mikage.core.plan.modes import with_modes  # noqa: E402
from mikage.core.plan.names import load_satellite_names  # noqa: E402
from mikage.core.plan.outages import attach, leave_out, load_outages  # noqa: E402
from mikage.core.plan.satellites import platform_key  # noqa: E402
from mikage.core.plan.stations import load_network  # noqa: E402
from mikage.core.plan.track import satellite_track, track_rows  # noqa: E402
from mikage.core.request.route import system_names  # noqa: E402


def sky(ask: dict) -> None:
    """天空図: MIKAGE の表示の窓口（core/dash_views/sky.py）にそのまま聞いた答え（ページが描いたものと比べる）。"""
    from mikage.core.analysis_server import _ask_directly
    from mikage.core.config import load_jsonc
    from mikage.core.dash_views import Views
    from mikage.core.dash_views.plain import PlainViewEnv

    with open(ask["config"], encoding="utf-8") as f:
        config = load_jsonc(f.read())
    status, answer = Views(PlainViewEnv(lambda: {"config": config}, _ask_directly)).handle("POST", "/sky/sky", {}, ask["sky"])
    json.dump({"status": status, **answer}, sys.stdout, ensure_ascii=False)


def main() -> None:
    ask = json.load(sys.stdin)
    if "sky" in ask:
        sky(ask)
        return
    config, _problems = read_config_file(ask["config"])
    set_kinds(config.satellite_kinds)
    client = EsriClient(url_transport())
    sats, problems = load_satellites(client, config.satellite_catalogs[0])
    if config.satellite_aliases:
        names, _more = load_satellite_names(client, config.satellite_aliases)
        if names:
            sats = [replace(s, aliases=tuple(sorted(names.expand(s.name, s.id)))) for s in sats]
    modes, more = load_sensor_modes(client, config.sensor_catalogs)
    outages = load_outages(client, config.satellite_outages) if config.satellite_outages else []
    sats = attach(with_modes(sats, modes), outages, system_names(config.request_exports))
    if "pass" in ask:
        # 衛星パス: 1 機 1 つ（いつものモード）、名前で選んだもの（なければすべて）の時点の前後の一覧の行
        seen, one = set(), []
        for s in sats:
            if s.primary is False or platform_key(s) in seen:
                continue
            seen.add(platform_key(s))
            one.append(s)
        want = ask["pass"].get("names")
        if want:
            one = [s for s in one if s.name in want]
        at, window = ask["pass"]["at"], ask["pass"]["window"] * 60000
        tracks = [t for t in (satellite_track(s, at - window, at + window, None, None, None, at) for s in one) if t is not None]
        json.dump({"rows": track_rows(tracks, at)}, sys.stdout, ensure_ascii=False)
        return
    targets = [PlanTarget(t["label"], (t["lon"], t["lat"]), [], None) for t in ask["targets"]]
    options = PlanOptions(start=ask["start"], end=ask["end"], maxOffNadir=None, daylight="optical", minSunElevation=10,
                          now=ask["start"])
    result = plan_access(sats, targets, options)
    leave_out(result, sats, ask["start"])
    add_deliveries(result.opportunities, sats, load_network(client, config.ground_stations), system_names(config.request_exports))
    ops = sorted(result.opportunities, key=lambda op: (op.time, sats[op.satellite].name, sats[op.satellite].mode or ""))
    json.dump({
        "satellites": sorted({s.name for s in sats}),
        "problems": problems + more,
        "ops": [{"time": op.time, "satellite": sats[op.satellite].name, "mode": sats[op.satellite].mode or "", "target": op.target,
                 "optical": not sats[op.satellite].sar,
                 "delivery": op.delivery and {"station": op.delivery.station.id, "registered": op.delivery.registered,
                                              "long": op.delivery.registered_long}} for op in ops],
        "outaged": result.outaged,
    }, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
