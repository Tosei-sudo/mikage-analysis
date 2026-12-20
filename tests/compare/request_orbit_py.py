"""
比べるテスト tests/compare/request-orbit.test.ts の Python 側: 日次の計算の軌道の道（衛星のパスへの割り当て・まとめ・分担・
使用時間・前回の撮り方・残りの撮像機会・パスの時刻の雲量）。標準入力の JSON（場面の並び）を MIKAGE の
mikage/core/request（MIKAGE_DIR を PYTHONPATH に）に通し、答えを標準出力の JSON で返す。依頼・衛星・出力履歴・年間撮像上限の
読み方は request_py.py のものを使う。

場面: {"op": "passes" | "day" | "simulate", ...}。値の名前は TS の名前（camelCase）。
"""
from __future__ import annotations

import json
import math
import sys
from datetime import date

from mikage.core.plan.weather import CloudSeries
from mikage.core.request import chances as chances_mod, daily, geometry, simulate as sim_mod, use_time, workflow
from mikage.core.request.covered import Covered
from mikage.core.request.passes import day_passes, find_passes
from mikage.core.request.systems import export_systems_of

from request_py import cand_out, history_of, quota_data_of, request_of, sat_of


def forecasts_of(d: dict) -> dict:
    return {k: CloudSeries(v["times"], [math.nan if x is None else x for x in v["cover"]]) for k, v in (d or {}).items()}


def num(v):
    return None if v is None or (isinstance(v, float) and not math.isfinite(v)) else v


def op_out(o) -> dict:
    return {"satellite": o.satellite, "time": o.time, "offNadir": o.offNadir, "incidence": o.incidence, "side": o.side,
            "ascending": o.ascending, "sunElevation": o.sunElevation, "frames": o.frames, "squint": o.squint, "cloud": num(o.cloud)}


def passes_out(p, requests) -> dict:
    return {
        "known": sorted(p.known), "problems": list(p.problems),
        "ops": {r.id: [op_out(o) for o in p.ops.get(r.id, ())] for r in requests},
        "blocked": {r.id: [[i, t] for i, t, _ in p.blocked.get(r.id, ())] for r in requests},
        "offClock": {r.id: [[i, t] for i, t in p.off_clock.get(r.id, ())] for r in requests},
        "targets": {r.id: [list(p.targets[r.id].center), len(p.targets[r.id].points), len(p.targets[r.id].cells or ())]
                    for r in requests if r.id in p.targets},
    }


def shot_out(s) -> list:
    return [s.sat, s.time, s.frames, s.side, s.ascending, len(s.members), num(s.gain)]


def orbit_cand_out(c, uses) -> dict:
    out = cand_out(c)
    out.update({
        "shots": [shot_out(s) for s in c.shots], "coverage": num(c.coverage), "shotCloud": num(c.shot_cloud), "gain": num(c.gain),
        "part": c.part, "parts": c.parts, "passId": c.pass_id, "useText": c.use_text, "planned": c.planned,
        "member": c.member, "merged": c.merged,
        "orbitTexts": [daily.merge_text(c), daily.pass_text(c), daily.cloud_tip(c), daily.part_text(c), geometry.look_text(c),
                       daily.cover_text(c), daily.satellite_name(c)],
    })
    return out


def covered_of(d: dict) -> dict:
    return {k: Covered(v.get("taken", []), v.get("waiting", []), v.get("waitingDays", [])) for k, v in (d or {}).items()}


def last_looks_of(d: dict) -> dict:
    return {k: geometry.LastLook(v["day"], v["satellite"], v.get("mode", ""), v.get("orbitDir", ""), v.get("lookSide", ""),
                                 v.get("incidence")) for k, v in (d or {}).items()}


def others_of(rows: list) -> list:
    return [use_time.OtherUse(o["satellite"], o["start"], o["end"], o["ascending"], o.get("passId", "")) for o in rows or ()]


def clouds_out(clouds) -> dict:
    return {"values": {k: num(v) for k, v in sorted(clouds.items())}, "timed": sorted(clouds.timed)}


def chances_out(chances) -> dict:
    return {k: [v.today, v.left, v.until.isoformat(), v.whole, [v.clearer[0].isoformat(), v.clearer[1]] if v.clearer else None]
            for k, v in sorted((chances or {}).items())}


def run(case: dict):
    op = case["op"]
    problems: list = []
    systems = export_systems_of(case.get("systems"), problems)
    sats = [sat_of(s) for s in case.get("sats", [])]
    requests = [request_of(r) for r in case.get("requests", [])]
    now = case["now"]
    if op == "passes":
        p = find_passes(requests, case["from"], case["to"], sats, now)
        return passes_out(p, requests)
    history = [history_of(h) for h in case.get("history", [])]
    quotas = quota_data_of(case["quotas"]) if case.get("quotas") else None
    forecasts = forecasts_of(case.get("forecasts"))
    start = date.fromisoformat(case["start"])
    look = case.get("look", 0)
    missed = sim_mod.missed_ids(history)
    if op == "day":
        day = start
        passes = day_passes(requests, day, sats, now)
        ahead = None
        looked = chances_mod.wanted(requests, day, missed) if look > 0 else []
        if looked:
            ahead = find_passes(looked, *chances_mod.ahead_span(day, look), sats, now)
        used = workflow.orbiting(systems, sats)
        clouds = workflow.clouds_of(requests, day, forecasts, passes=passes, sats=used, radar=workflow.radar_of(sats))
        chances = chances_mod.chances_of(looked, day, passes, ahead, sats, forecasts, used, clouds, look) if ahead else None
        cands = daily.gather(requests, day, sats, clouds, missed, covered_of(case.get("covered")), chances)
        looks = last_looks_of(case.get("lastLooks"))
        for c in cands:
            c.last_look = looks.get(c.request.id)
            hand = (case.get("manual") or {}).get(c.key)
            if hand:
                c.manual = hand
            pinned = (case.get("pinned") or {}).get(c.key)
            if pinned:
                c.pinned = tuple(pinned)
        book = quotas.book(day) if quotas is not None and quotas.quotas else None
        uses = use_time.UseBook(others_of(case.get("others")))
        cands = daily.allocate(cands, systems, sats, passes, day, book, uses)
        return {
            "places": [list(p) for p in workflow.forecast_places(requests, day, sats, missed)],
            "orbiting": sorted(used), "clouds": clouds_out(clouds), "chances": chances_out(chances),
            "passes": passes_out(passes, requests),
            "cands": [orbit_cand_out(c, uses) for c in cands], "rooms": daily.room_text(cands, systems, sats, day, now),
            "useTexts": [list(t) for t in uses.texts()],
            "own": [[o.satellite, o.start, o.end, o.ascending, o.pass_id] for o in uses.own()],
        }
    days = case["days"]
    passes = sim_mod.run_passes(requests, start, days, sats, now)
    used = workflow.orbiting(systems, sats)
    radar = workflow.radar_of(sats)

    def clouds(day):
        return workflow.clouds_of(requests, day, forecasts, passes=passes, sats=used, radar=radar) if forecasts else {}

    last_day = sim_mod.horizon_days(start, days)[-1]

    def chances(ledger, day, day_clouds):
        n = min(look, (last_day - day).days)
        return chances_mod.chances_of(chances_mod.wanted(ledger, day, missed if day == start else ()), day, passes, passes, sats,
                                      forecasts, used, day_clouds, n)

    s = sim_mod.simulate(requests, start, days, systems, sats, clouds, history, None, passes, quotas, chances if look > 0 else None)
    return {"days": [{
        "day": d.day.isoformat(), "candidates": d.candidates, "taken": d.taken, "over": d.over, "spilled": d.spilled,
        "cloud": d.cloud, "noSystem": d.no_system, "noPass": d.no_pass, "merged": d.merged, "raised": d.raised,
        "carried": d.carried, "lost": d.lost, "short": d.short, "quota": d.quota, "useTime": d.use_time, "outage": d.outage,
        "partial": d.partial, "expired": [[e.request.id, e.day.isoformat(), e.reason] for e in d.expired],
        "used": {k: list(v) for k, v in sorted(d.used.items())},
    } for d in s.days], "summary": [[label, f(s)] for label, f in sim_mod.SUMMARY]}


def main() -> None:
    cases = json.load(sys.stdin)
    out = []
    for case in cases:
        try:
            out.append(run(case))
        except Exception as error:  # 答えの違いとして見えるように
            import traceback

            out.append({"error": f"{type(error).__name__}: {error}", "trace": traceback.format_exc()})
    json.dump(out, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
