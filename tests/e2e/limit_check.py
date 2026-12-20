"""
上限シミュレーションの e2e（tests/e2e/limit-sim.test.ts）: 模擬サーバーの撮像依頼の台帳・出力履歴・年間撮像上限・衛星カタログ・
障害情報を MIKAGE が上限シミュレーションの画面（ui/limit_sim_dialog.py）と同じに読み、同じ開始日・日数・時刻で、設定の上限と
試す上限（change）を回した合計（SUMMARY）と期限切れの依頼を返す。ページが同じ表を自分で読んで（src/dash/plan-data.ts）同じ答えに
なるかを見る。雲量の予報は模擬の設定ファイルになし。入力は標準入力の JSON、答えは標準出力。
"""
import json
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from dataclasses import replace  # noqa: E402
from datetime import date  # noqa: E402

from mikage.core.config import read_config_file  # noqa: E402
from mikage.core.esri import EsriClient  # noqa: E402
from mikage.core.job_tools import url_transport  # noqa: E402
from mikage.core.plan.catalogs import load_satellites, load_sensor_modes  # noqa: E402
from mikage.core.plan.kinds import set_kinds  # noqa: E402
from mikage.core.plan.modes import with_modes  # noqa: E402
from mikage.core.plan.names import load_satellite_names  # noqa: E402
from mikage.core.plan.outages import attach, load_outages  # noqa: E402
from mikage.core.request.api import (  # noqa: E402
    SUMMARY, QuotaData, ScheduleRepository, SystemChange, chances_of, changed_systems, history_where, horizon_days, missed_ids,
    run_passes, simulate, wanted,
)
from mikage.core.request.route import system_names  # noqa: E402
from mikage.core.request.workflow import orbiting  # noqa: E402


def main() -> None:
    ask = json.load(sys.stdin)
    config, _problems = read_config_file(ask["config"])
    set_kinds(config.satellite_kinds)
    client = EsriClient(url_transport())
    # 衛星（撮像計画のドックの「衛星カタログを取得」と同じ）と障害情報（障害のシステムは requestExports の割り当てで）
    sats, _p = load_satellites(client, config.satellite_catalogs[0])
    if config.satellite_aliases:
        names, _more = load_satellite_names(client, config.satellite_aliases)
        if names:
            sats = [replace(s, aliases=tuple(sorted(names.expand(s.name, s.id)))) for s in sats]
    modes, _more = load_sensor_modes(client, config.sensor_catalogs)
    outages = load_outages(client, config.satellite_outages) if config.satellite_outages else []
    systems = config.request_exports
    sats = attach(with_modes(sats, modes), outages, system_names(systems))
    # 台帳（_load）
    store = config.request_stores[0]
    repo = ScheduleRepository(client, store, None)
    start = date.fromisoformat(ask["start"])
    days = ask["days"]
    run = horizon_days(start, days)
    requests = repo.load_requests()
    history = repo.load_history(history_where(store, open_rows=True)) if store.history else []
    quotas = repo.read_quota_data([run[0], run[-1]]) if store.quotas else QuotaData()
    # 試算（_simulate: 雲量の予報なし）
    look = store.look_ahead_days
    missed = missed_ids(history)
    last_day = run[-1]

    def chances_for(systems_, passes):
        if look <= 0 or passes is None:
            return None
        used = orbiting(systems_, sats)

        def of(ledger, day, day_clouds):
            n = min(look, (last_day - day).days)
            return chances_of(wanted(ledger, day, missed if day == start else ()), day, passes, passes, sats, {}, used, day_clouds, n)
        return of

    changes = {name: SystemChange(c["enabled"], c.get("count"), c.get("scenes"), dict(c.get("quota") or {}))
               for name, c in ask.get("change", {}).items()}
    tried = changed_systems(systems, changes) if changes else list(systems)
    passes = run_passes(requests, start, days, sats, ask["now"])
    base = simulate(requests, start, days, systems, sats, None, history, None, passes, quotas, chances_for(systems, passes))
    trial = simulate(requests, start, days, tried, sats, None, history, None, passes, quotas, chances_for(tried, passes))
    json.dump({
        "requests": len(requests),
        "satellites": len(sats),
        "base": [[label, f(base)] for label, f in SUMMARY],
        "trial": [[label, f(trial)] for label, f in SUMMARY],
        "expired": sorted(e.request.id for e in trial.expired),
    }, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
