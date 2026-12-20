"""
比べるテスト（tests/compare/request-*.test.ts）の Python 側: 標準入力の JSON（場面の並び）を MIKAGE の
mikage/core/request（MIKAGE_DIR を PYTHONPATH に）に通し、答えを標準出力の JSON で返す。
TS 側（src/request）にも同じ場面を通して、答えが同じかを比べる。

場面: {"op": "simulate" | "allocate" | "systems" | "quota", ...}。値の名前は TS の名前（camelCase）。
"""
from __future__ import annotations

import json
import math
import sys
from datetime import date

from mikage.core.plan.satellites import SatelliteSpec
from mikage.core.request import daily, groups as groups_mod, quota as quota_mod, shares as shares_mod, simulate as sim_mod
from mikage.core.request import store as store_mod
from mikage.core.request.model import ImagingRequest
from mikage.core.request.store import HistoryRow, ShotRow
from mikage.core.request.systems import export_systems_of
from mikage.core.request.weather import Clouds

REQUEST_FIELDS = {
    "id": "id", "name": "name", "group": "group", "category": "category", "achieve": "achieve", "start": "start", "end": "end",
    "repeat": "repeat", "status": "status", "priority": "priority", "boost": "boost", "kind": "kind", "series": "series",
    "satellites": "satellites", "modes": "modes", "offNadirMin": "off_nadir_min", "offNadirMax": "off_nadir_max",
    "incidenceMin": "incidence_min", "incidenceMax": "incidence_max", "lookSide": "look_side", "orbitDir": "orbit_dir",
    "resolution": "resolution", "timeOfDay": "time_of_day", "timeFrom": "time_from", "timeTo": "time_to",
    "cloudNoGo": "cloud_no_go", "timesMin": "times_min", "timesMax": "times_max", "timesGap": "times_gap",
    "systems": "systems", "shapeKind": "shape_kind", "rings": "rings", "created": "created",
}


def num(v):
    return math.nan if v is None else v


def request_of(d: dict) -> ImagingRequest:
    kw = {py: d[ts] for ts, py in REQUEST_FIELDS.items() if ts in d}
    kw["start"], kw["end"] = num(d.get("start")), num(d.get("end"))
    return ImagingRequest(**kw)


def sat_of(d: dict) -> SatelliteSpec:
    return SatelliteSpec(
        name=d["name"], id=d["id"], tle1=d.get("tle1", ""), tle2=d.get("tle2", ""), maxOffNadir=d["maxOffNadir"],
        minOffNadir=d["minOffNadir"], swath=d["swath"], length=d["length"], scenesPerPass=d["scenesPerPass"],
        minInterval=d["minInterval"], maxPerDay=d["maxPerDay"], leadTime=d["leadTime"], series=d["series"], lookSide=d["lookSide"],
        sar=d["sar"], source=d["source"], sensor=d.get("sensor"), mode=d.get("mode"), resolution=d.get("resolution"),
        system=d.get("system"), aliases=tuple(d.get("aliases") or ()), shotsPerPass=d.get("shotsPerPass", 0),
        kind_given=d["kindName"], daylight_given=d["daylight"], minSunElevation=d.get("minSunElevation"),
        maxSquint=d.get("maxSquint", 0.0),
    )


def history_of(d: dict) -> HistoryRow:
    return HistoryRow(run_id="", run_date=0, day=d.get("day", ""), request_id=d["requestId"], result=d.get("result", "採用"),
                      captured=d.get("captured", "未判定"), adoption=d.get("adoption", ""), boost_done=d.get("boostDone", 0),
                      shot_id=d.get("shotId", ""))


def shot_of(d: dict) -> ShotRow:
    return ShotRow(shot_id=d["shotId"], run_id="", run_date=0, day=d["day"], satellite=d.get("satellite", ""),
                   pass_time=d.get("passTime"), scenes=d.get("scenes"), request_id=d.get("requestId", ""),
                   sensor=d.get("sensor", ""), mode=d.get("mode", ""), captured=d.get("captured", "未判定"),
                   uncounted=d.get("uncounted"), team=d.get("team", ""))


def quota_data_of(d: dict) -> quota_mod.QuotaData:
    out = quota_mod.QuotaData()
    out.quotas = quota_mod.quotas_of(d.get("quotaRows", []), d["quotaFields"], out.problems)
    out.shots = [shot_of(s) for s in d.get("shots", [])]
    for r in d.get("rows", []):
        row = history_of(r)
        out.rows.setdefault(row.shot_id, []).append(row)
    out.looked = d.get("looked", True)
    out.shares = shares_mod.shares_of(d.get("shareRows", []), d.get("shareFields", {}), out.problems)
    out.parents = dict(d.get("parents", {}))
    out.order = dict(d.get("order", {}))
    out.request_teams = dict(d.get("requestTeams", {}))
    return out


def clouds_of(d: dict):
    if not d:
        return None

    def of(day: date):
        got = d.get(day.isoformat()) or {}
        return Clouds(got.get("values", {}), timed=got.get("timed", ()))

    return of


def cand_out(c) -> dict:
    return {
        "key": c.key, "result": c.result, "reason": c.reason, "system": c.system.system if c.system else None,
        "satellite": (c.satellite.name, c.satellite.mode) if c.satellite else None, "scenes": c.scenes,
        "warnings": list(c.warnings), "boostOffer": c.boost_offer, "boostReason": c.boost_reason, "priority": c.priority,
        "held": c.held, "near": c.near, "weather": c.weather, "mixed": c.mixed, "cloud": c.cloud,
        "opticalCloud": c.optical_cloud, "cloudyKinds": list(c.cloudy_kinds), "paced": c.paced[0] if c.paced else None,
        "texts": [daily.kind_text(c), daily.pace_text(c), daily.occurrence_text(c), daily.chance_text(c)],
    }


def systems_out(systems) -> list:
    return [{"system": s.system, "label": s.label, "kind": s.kind, "kinds": list(s.kinds), "series": s.series,
             "satellites": s.satellites, "order": s.order, "limit": s.limit, "quota": s.quota, "sceneKm": list(s.scene_km),
             "orbit": s.orbit, "merge": s.merge, "mergeMargin": s.merge_margin, "share": s.share,
             "useTime": [s.use_time.setup, s.use_time.per_pass, s.use_time.per_day]} for s in systems]


def changes_of(d: dict) -> dict:
    return {k: sim_mod.SystemChange(v["enabled"], v.get("count"), v.get("scenes"), dict(v.get("quota") or {})) for k, v in d.items()}


def plain_num(v):
    return None if isinstance(v, float) and not math.isfinite(v) else v


def request_out(r: ImagingRequest) -> dict:
    out = {ts: getattr(r, py) for ts, py in REQUEST_FIELDS.items()}
    out.update(managementNo=r.management_no, identificationNo=r.identification_no, namedAreaId=r.named_area_id,
               requester=r.requester, note=r.note, updated=r.updated, objectId=r.object_id)
    return {k: plain_num(v) for k, v in out.items()}


def rows_out(case: dict) -> dict:
    """The rows of the tables read as MIKAGE reads them (store.request_of …, groups.groups_of・tree)."""
    f = case["fields"]
    rf = {**store_mod.DEFAULT_REQUEST_FIELDS, **f["request"]}
    hf = {**store_mod.DEFAULT_HISTORY_FIELDS, **f["history"]}
    sf = {**store_mod.DEFAULT_SHOT_FIELDS, **f["shot"]}
    gf = {**groups_mod.DEFAULT_GROUP_FIELDS, **f["group"]}
    requests = [store_mod.request_of(x["attributes"], x.get("geometry"), rf, "OBJECTID") for x in case["requests"]]
    requests = sorted((r for r in requests if r), key=lambda r: (r.name, r.id))
    history = []
    for a in case["history"]:
        if not store_mod._text(a.get(hf["requestId"])) or store_mod._text(a.get(hf["result"])) == store_mod.UNREQUESTED:
            history.append(None)
            continue
        h = store_mod.history_row_of(a, None, hf, "OBJECTID")
        history.append({"day": h.day, "requestId": h.request_id, "result": h.result, "captured": h.captured, "adoption": h.adoption,
                        "boostDone": h.boost_done, "shotId": h.shot_id})
    shots = []
    for a in case["shots"]:
        s = store_mod.shot_row_of(a, None, sf, "OBJECTID")
        shots.append({"shotId": s.shot_id, "day": s.day, "satellite": s.satellite, "passTime": plain_num(s.pass_time), "scenes": s.scenes,
                      "requestId": s.request_id, "sensor": s.sensor, "mode": s.mode, "captured": s.captured, "uncounted": s.uncounted,
                      "team": s.team})
    groups = groups_mod.groups_of(case["groups"], gf, "OBJECTID")
    tree = [[g.name, d, g.parent] for g, d in groups_mod.tree(groups)]
    return {"requests": [request_out(r) for r in requests], "history": history, "shots": shots,
            "groups": [[g.name, g.order, g.parent] for g in groups], "tree": tree}


def run(case: dict):
    op = case["op"]
    if op == "rows":
        return rows_out(case)
    problems: list = []
    systems = export_systems_of(case.get("systems"), problems)
    if op == "systems":
        return {"systems": systems_out(systems), "problems": problems}
    sats = [sat_of(s) for s in case.get("sats", [])]
    requests = [request_of(r) for r in case.get("requests", [])]
    history = [history_of(h) for h in case.get("history", [])]
    quotas = quota_data_of(case["quotas"]) if case.get("quotas") else None
    if op == "quota":
        day = date.fromisoformat(case["start"])
        usages = quotas.usages(day, tuple(case["replanned"]) if case.get("replanned") else None, None, case.get("limited", False))
        return {"problems": quotas.problems, "usages": [
            {"label": u.quota.label, "window": [u.window.first.isoformat(), u.window.end.isoformat()], "initial": u.initial,
             "used": u.used, "pending": u.pending, "uncounted": u.uncounted, "remaining": u.remaining,
             "pace": u.pace(day), "text": u.text(), "paceText": u.pace_text(day), "low": u.low(),
             "teams": [[p.team, p.share, p.used, p.pending, p.remaining] for p in u.teams],
             "shots": [[s.shot.shot_id, s.state, s.team, s.pool, s.replanned] for s in u.shots]} for u in usages]}
    if case.get("changes"):
        systems = sim_mod.changed_systems(systems, changes_of(case["changes"]))
    start = date.fromisoformat(case["start"])
    clouds = clouds_of(case.get("clouds"))
    if op == "allocate":
        missed = sim_mod.missed_ids(history)
        day_clouds = clouds(start) if clouds else Clouds()
        cands = daily.gather(requests, start, sats, day_clouds, missed)
        for c in cands:
            hand = (case.get("manual") or {}).get(c.key)
            if hand:
                c.manual = hand
        book = quotas.book(start) if quotas is not None and quotas.quotas else None
        cands = daily.allocate(cands, systems, sats, None, start, book)
        return {"cands": [cand_out(c) for c in cands], "rooms": daily.room_text(cands, systems, sats, start)}
    s = sim_mod.simulate(requests, start, case["days"], systems, sats, clouds, history, None, None, quotas)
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
            out.append({"error": f"{type(error).__name__}: {error}"})
    json.dump(out, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
