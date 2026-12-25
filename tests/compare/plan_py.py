"""
撮像計画の計算（MIKAGE の mikage.core.plan）に、TypeScript の移植（src/orbit/）と同じ入力を通して答えを JSON で返す。
tests/compare/plan-compare.test.ts が runPython("plan_py.py", {...}) で呼ぶ。入力は標準入力の JSON（cmd と値）、答えは標準出力。
"""
import json
import math
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from mikage.core.plan.access import (  # noqa: E402
    PlanOptions, PlanTarget, least_squint, look_once, plan_access, satrec_of, squint_span,
)
from mikage.core.plan.kinds import DEFAULT_KINDS, satellite_kinds_of  # noqa: E402
from mikage.core.plan.outages import (  # noqa: E402
    attach, leave_out, on_day, outage_of, outage_reason, stopped, summary_text, system_limits, warning_of,
)
from mikage.core.plan.satellites import SatelliteSpec, satellite_catalog_of, satellite_of  # noqa: E402
from mikage.core.plan.targets import cells_of  # noqa: E402
from mikage.core.plan.weather import apply_clouds, cloud_at, CloudSeries, forecast_urls, key_of, CloudForecastConfig  # noqa: E402
from mikage.core.plan.names import plain  # noqa: E402
from mikage.core.plan.modes import DEFAULT_MODE_LINK_FIELDS, link_problems, mode_link_of, sensor_catalog_of, sensor_mode_of, with_modes  # noqa: E402
from mikage.core.plan.scene import ground_state_at, pass_shapes  # noqa: E402
from mikage.core.cloud_cover import map_grid  # noqa: E402
from mikage.core.plan.track import (  # noqa: E402
    reach_angles, satellite_track, step_for, tick_minutes, track_rows, track_shapes, track_ticks, wrap_line, wrap_polygon,
)
from mikage.core.plan import delivery_trial as trial  # noqa: E402
from mikage.core.plan.delivery import add_deliveries, next_open, span_text, way_lines  # noqa: E402
from mikage.core.plan.stations import (  # noqa: E402
    DEFAULT_STATION_FIELDS, DEFAULT_STATION_LINK_FIELDS, DEFAULT_STEP_FIELDS, DownlinkNetwork, link_of, station_of, step_of,
)
from datetime import date  # noqa: E402


def clean(v):
    """NaN・無限は null（JSON に書けない）。タプルは配列。"""
    if isinstance(v, float):
        return v if math.isfinite(v) else None
    if isinstance(v, (list, tuple)):
        return [clean(x) for x in v]
    if isinstance(v, dict):
        return {k: clean(x) for k, x in v.items()}
    if hasattr(v, "tolist"):
        return clean(v.tolist())
    return v


SPEC_KEYS = ("name", "id", "tle1", "tle2", "maxOffNadir", "minOffNadir", "swath", "length", "scenesPerPass", "minInterval", "maxPerDay",
             "leadTime", "series", "lookSide", "sar", "source", "sensor", "mode", "system", "minSunElevation", "maxSquint", "shotsPerPass", "satId")


def sat_of(d):
    spec = {k: d[k] for k in SPEC_KEYS if k in d and d[k] is not None or k in ("minSunElevation",) and k in d}
    spec.setdefault("sensor", None)
    return SatelliteSpec(**spec, kind=d.get("kind"), kind_given=d.get("kindName", ""), daylight_given=d.get("daylight"),
                         aliases=tuple(d.get("aliases") or ()))


def target_of(d):
    return PlanTarget(d.get("label", ""), tuple(d["center"]), [tuple(p) for p in d.get("points") or []],
                      [tuple(p) for p in d["cells"]] if d.get("cells") else None)


def options_of(d):
    az = d.get("azimuth")
    return PlanOptions(
        start=d["start"], end=d["end"], maxOffNadir=d.get("maxOffNadir"), daylight=d.get("daylight", "optical"),
        minSunElevation=d.get("minSunElevation", 10), step=d.get("step", 60), now=d.get("now"),
        minIncidence=d.get("minIncidence"), maxIncidence=d.get("maxIncidence"), pass_=d.get("pass"), side=d.get("side"),
        azimuth=tuple(az) if az else None, squintSpans=bool(d.get("squintSpans")),
    )


def op_json(op):
    out = {k: getattr(op, k) for k in (
        "satellite", "target", "time", "offNadir", "incidence", "elevation", "side", "ascending", "sunElevation", "range", "width",
        "strips", "length", "frames", "coverage", "window", "along", "tleAge", "azimuth", "satEcef", "orbitRadius", "cloud",
        "squint", "shift", "squintSpan")}
    out["cells"] = op.cells.tolist() if op.cells is not None else None
    out["cellsAlong"] = op.cellsAlong.tolist() if op.cellsAlong is not None else None
    return out


def outages_of(rows):
    found = [outage_of(r, FIELDS) for r in rows]
    return [o for o in found if o is not None]


FIELDS = {
    "id": "OUTAGE_ID", "satellite": "SAT_NAME", "sensor": "SENSOR", "mode": "SENSOR_MODE", "reason": "OUTAGE_REASON",
    "start": "START_TIME", "expected": "EXPECTED_END", "recovered": "RECOVERED_AT",
    "stop": "STOP_IMAGING", "noAscRight": "NO_ASC_RIGHT", "noAscLeft": "NO_ASC_LEFT", "noDescRight": "NO_DESC_RIGHT",
    "noDescLeft": "NO_DESC_LEFT", "maxOffNadir": "LIMIT_OFF_NADIR", "maxPerDay": "LIMIT_PER_DAY",
    "scenesPerPass": "LIMIT_SCENES_PER_PASS", "minInterval": "LIMIT_INTERVAL_MIN", "noNight": "NO_NIGHT",
    "other": "OTHER_IMPACT", "note": "NOTE", "system": "SYSTEM_NAME", "ordersPerDay": "LIMIT_ORDERS_PER_DAY", "scenesPerDay": "LIMIT_SCENES_PER_DAY",
}


def plan(case):
    sats = [sat_of(s) for s in case["sats"]]
    targets = [target_of(t) for t in case["targets"]]
    options = options_of(case["options"])
    if case.get("outages"):
        sats = attach(sats, outages_of(case["outages"]))
    result = plan_access(sats, targets, options)
    if case.get("outages"):
        leave_out(result, sats, case["now"])
    if case.get("clouds"):
        forecasts = {k: CloudSeries(v["times"], [math.nan if c is None else c for c in v["cover"]]) for k, v in case["clouds"].items()}
        apply_clouds(result.opportunities, sats, targets, forecasts)
    return {"opportunities": [op_json(o) for o in result.opportunities], "problems": result.problems, "tooSoon": result.tooSoon,
            "outaged": result.outaged}


def squint(case):
    sat = sat_of(case["sat"])
    orbit = satrec_of(sat)
    out = []
    for q in case["asks"]:
        target = tuple(q["target"])
        lo, hi = q.get("minIncidence"), q.get("maxIncidence")

        def fits(l, lo=lo, hi=hi):
            ok = (l.offNadir <= q["limit"] + 1e-9)
            if lo is not None:
                ok = ok & (l.incidence >= lo)
            if hi is not None:
                ok = ok & (l.incidence <= hi)
            return ok

        found = least_squint(orbit, target, q["t0"], q["maxSquint"], fits)
        once = look_once(orbit, target, q["t0"])
        out.append({
            "found": None if found is None else {k: getattr(found, k) for k in ("time", "squint", "offNadir", "across", "incidence", "elevation", "azimuth", "range", "left", "ascending")},
            "once": None if once is None else {k: getattr(once, k) for k in ("time", "squint", "offNadir", "across", "incidence", "elevation", "azimuth", "range", "left", "ascending")},
            "span": squint_span(sat, orbit, target, q["t0"], q["limit"]),
        })
    return out


def outages(case):
    found = outages_of(case["rows"])
    sats = attach([sat_of(s) for s in case["sats"]], found)
    now = case["now"]
    out = {"outages": [{"id": o.id, "target": o.target, "impacts": o.impacts(), "status": o.status(now), "end": o.end(now),
                        "short": o.short_text(now), "limits": o.limits} for o in found],
           "attached": [[o.id for o in s.outages] for s in sats], "days": []}
    for day in case["days"]:
        d = date.fromisoformat(day)
        first, last = case["ranges"][day]
        out["days"].append({
            "onDay": [{k: getattr(s, k) for k in ("maxOffNadir", "maxPerDay", "scenesPerPass", "minInterval")} for s in on_day(sats, d, now)],
            "limits": {sys_: system_limits(sats, sys_, d, now) for sys_ in case["systems"]},
            "stopped": [None if (o := stopped(s, first, last, now)) is None else o.id for s in sats],
            "warnings": [warning_of(s, first, last, now) for s in sats],
            "summary": summary_text(sats, first, last, now),
        })
    out["reason"] = outage_reason(found, now) if found else ""
    out["systemReason"] = outage_reason([o for o in found if o.for_system], now) if any(o.for_system for o in found) else ""
    return out


def catalog(case):
    kinds = satellite_kinds_of(case["kinds"], []) if case.get("kinds") else DEFAULT_KINDS
    problems = []
    cat = satellite_catalog_of(case["catalog"], problems, 0)
    cat.kinds = kinds
    out = []
    for row in case["rows"]:
        s = satellite_of(row, cat)
        if isinstance(s, str):
            out.append(s)
            continue
        out.append({k: getattr(s, k) for k in SPEC_KEYS} | {"kindName": s.kind_name, "daylight": s.daylight, "kind": s.kind,
                                                              "resolution": s.resolution})
    return {"sats": out, "kinds": [{"name": k.name, "daylight": k.daylight, "clouds": k.clouds} for k in kinds],
            "ofText": [kinds.of_text(t).name for t in case["texts"]]}


def misc(case):
    return {
        "cells": [cells_of([[[tuple(p) for p in ring] for ring in poly] for poly in shape]) for shape in case["shapes"]],
        "keys": [key_of(p) for p in case["places"]],
        "clouds": [cloud_at(CloudSeries(s["times"], [math.nan if c is None else c for c in s["cover"]]), t) for s, t in case["clouds"]],
        "urls": forecast_urls(CloudForecastConfig("https://api.open-meteo.com/v1/forecast", "Open-Meteo"), [tuple(p) for p in case["places"]], 3),
        "plain": [plain(x) for x in case["names"]],
    }


MODE_KEYS = ("sensor", "mode", "sar", "kind_name", "daylight", "maxOffNadir", "minOffNadir", "swath", "length", "lookSide", "scenesPerPass",
             "minInterval", "maxPerDay", "leadTime", "resolution", "primary", "shotsPerPass", "minSunElevation", "maxSquint", "modeId")


def modes(case):
    problems = []
    catalogs = [sensor_catalog_of(v, problems, i) for i, v in enumerate(case["catalogs"])]
    found = []
    for c, rows in zip(catalogs, case["rows"]):
        if c is None:
            continue
        found.extend(c.modes)
        found.extend(m for m in (sensor_mode_of(r, c) for r in rows) if m)
    links = [link for link in (mode_link_of(r, DEFAULT_MODE_LINK_FIELDS) for r in case.get("links") or []) if link]
    problems += link_problems(found, links)
    sats = with_modes([sat_of(d) for d in case["sats"]], found, links)
    return {
        "problems": problems,
        "modes": [{("kindName" if k == "kind_name" else k): getattr(m, k) for k in MODE_KEYS} for m in found],
        "sats": [{k: getattr(s, k) for k in SPEC_KEYS} | {"kindName": s.kind_name, "daylight": s.daylight, "resolution": s.resolution,
                                                          "primary": s.primary} for s in sats],
    }


def shapes(case):
    sats = [sat_of(d) for d in case["sats"]]
    targets = [target_of(t) for t in case["targets"]]
    result = plan_access(sats, targets, options_of(case["options"]))
    out = []
    for op in result.opportunities[:case["most"]]:
        sh = pass_shapes(sats[op.satellite], targets[op.target], op)
        orbit = satrec_of(sats[op.satellite])
        gs = ground_state_at(orbit, op.time + 30000, [-30, 0, 12.5])
        out.append({
            "time": op.time,
            "shapes": None if sh is None else {"track": sh.track, "reach": sh.reach, "scenes": sh.scenes, "position": sh.position, "sight": sh.sight},
            "ground": None if gs is None else {"lonLat": gs.lon_lat, "height": gs.height, "ascending": gs.ascending, "across": gs.across},
        })
    return out


def track(case):
    """衛星パス: 衛星ごとの地上軌跡・撮像可能な範囲（帯・描く輪）・時刻の印、一覧の行、帯の角、点の間隔と印の間隔、日付変更線の切り方。"""
    sats = [sat_of(d) for d in case["sats"]]
    at = case.get("at")
    tracks = [satellite_track(s, case["start"], case["end"], case.get("step"), case.get("maxOffNadir"), case.get("minSun"), at) for s in sats]
    out = []
    for t in tracks:
        if t is None:
            out.append(None)
            continue
        lines, rings = track_shapes(t)
        out.append({"times": t.times, "track": t.track, "heights": t.heights, "ascending": t.ascending, "open": t.open,
                    "bands": [{"side": b.side, "inner": b.inner, "outer": b.outer} for b in t.bands], "offNadir": t.offNadir,
                    "squint": t.squint, "lines": lines, "rings": rings, "ticks": track_ticks(t, at)})
    return {
        "tracks": out, "rows": track_rows([t for t in tracks if t is not None], at),
        "reach": [reach_angles(s, case.get("maxOffNadir")) for s in sats],
        "steps": [step_for(ms) for ms in case["spans"]], "tickMinutes": [tick_minutes(m) for m in case["minutes"]],
        "wrapLines": [wrap_line(line) for line in case["lines"]], "wrapPolygons": [wrap_polygon(ring) for ring in case["polygons"]],
    }


def _module_values(path, names):
    """QGIS のいるモジュール（読み込めない）から、決まりの値と関数を文として読む（ast）。"""
    import ast
    with open(os.path.join(os.environ["MIKAGE_DIR"], path), encoding="utf-8") as f:
        tree = ast.parse(f.read())
    out = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and getattr(node.targets[0], "id", "") in names:
            out[node.targets[0].id] = ast.literal_eval(node.value)
        elif isinstance(node, ast.FunctionDef) and node.name in names:
            scope = {"math": math}
            exec(compile(ast.Module([node], []), path, "exec"), scope)
            out[node.name] = scope[node.name]
    return out


def clouds(case):
    """雲量マップ: 地図の範囲の格子（map_grid）、見た目の段（qgis_io/cloud_layer.py）、再生の間隔と予報からの差の文（ui/cloud_dock.py）。"""
    layer = _module_values("mikage/qgis_io/cloud_layer.py", ("STYLES", "STYLE_LABELS"))
    dock = _module_values("mikage/ui/cloud_dock.py", ("FRAME_MS", "lead_text"))
    return {
        "grids": [list(map_grid(*b, **({"side": side} if side else {}))) for b, side in case["boxes"]],
        "styles": layer["STYLES"], "labels": layer["STYLE_LABELS"], "frame": dock["FRAME_MS"],
        "leads": [dock["lead_text"](ms, math.nan if issued is None else issued) for ms, issued in case["leads"]],
    }


def network_of(case):
    """地上局・紐付け・工程の行 → DownlinkNetwork（load_network の、読んだあと）。"""
    problems, stations = [], {}
    for row in case["stations"]:
        g = station_of(row, DEFAULT_STATION_FIELDS, problems)
        if g is not None and g.id in stations:
            problems.append(f"地上局「{g.name}」: 地上局 ID {g.id} が「{stations[g.id].name}」と重複（使わない）")
        elif g is not None:
            stations[g.id] = g
    links = [link_of(r, DEFAULT_STATION_LINK_FIELDS, tuple(stations.values()), problems) for r in case["links"]]
    steps = [step_of(r, DEFAULT_STEP_FIELDS, problems) for r in case["steps"]]
    return DownlinkNetwork(
        tuple(sorted(stations.values(), key=lambda g: g.id)), tuple(sorted((k for k in links if k), key=lambda k: k.id)),
        tuple(sorted((s for s in steps if s), key=lambda s: (s.order, s.id))), tuple(problems))


def step_json(s):
    return {"id": s.id, "name": s.name, "order": s.order, "typical": s.typical, "long": s.long, "satellite": s.satellite, "system": s.system,
            "station": s.station, "kind": s.kind, "hours": s.hours, "weekdays": s.weekdays, "source": s.source, "text": s.hours_text(),
            "minutes": trial.minutes_text(s)}


def way_json(w):
    return {"contact": w.contact, "received": w.received, "registered": w.registered,
            "legs": [[leg.step.id, leg.ready, leg.start, leg.end] for leg in w.legs]}


def delivery_json(d):
    if d is None:
        return None
    return {"imaged": d.imaged, "station": d.station.id, "waited": d.waited, "usual": way_json(d.usual), "long": way_json(d.long),
            "lines": [*way_lines(d), *way_lines(d, True)]}


def deliveries(case):
    """地上局の 3 つの表の行・衛星・対象から、機会ごとの登録見込み（add_deliveries）と、入手時間の試算（delivery_trial）。"""
    network = network_of(case)
    sats, targets = [sat_of(s) for s in case["sats"]], [target_of(t) for t in case["targets"]]
    system_of = {id(s): n for s, n in zip(sats, case["systems"])}
    own = lambda s: system_of[id(s)]  # noqa: E731
    flows, of = trial.flows_of(sats, network, own)
    # TLE のない衛星は計算に入れない（番号は残す）
    flying = [i for i, s in enumerate(sats) if s.tle1]
    ops = plan_access([sats[i] for i in flying], targets, options_of(case["options"])).opportunities
    add_deliveries(ops, [sats[i] for i in flying], network, own)
    shots = [*trial.assumed_shots(flows, case["assumed"]), *trial.shots_of(ops, targets, [of[i] for i in flying])]
    tried = []
    for without in case["without"]:
        trial.deliver_shots(shots, flows, {(flows[f].key, g) for f, g in without})
        tried.append({
            "shots": [{"flow": s.flow, "imaged": s.imaged, "target": s.target, "assumed": s.assumed, "delivery": delivery_json(s.delivery),
                       "taken": [trial.taken_ms(s.delivery), trial.taken_ms(s.delivery, True)] if s.delivery else None,
                       "stretches": list(trial.stretches(s.delivery)) if s.delivery else [], "path": trial.path_parts(s, flows[s.flow].name)} for s in shots],
            "typical": [list(trial.typical(shots, i).text()) for i in range(len(flows))],
        })
    return {
        "problems": network.problems, "steps": [step_json(s) for s in network.steps],
        "stations": [[g.id, g.name, g.lon, g.lat, g.min_elevation, g.operator, g.note] for g in network.stations],
        "links": [[k.id, k.station, k.satellite, k.system, k.receive, k.wait, k.wait_long] for k in network.links],
        "ops": [delivery_json(o.delivery) for o in ops], "of": of,
        "flows": [{"name": f.name, "kind": f.kind, "system": f.system, "orbitless": f.orbitless, "names": trial.step_names([f]),
                   "receive": trial.receive_text(f.routes) if f.routes else "", "waits": [trial.wait_text(r) for r in f.routes],
                   "lines": [[[s.id for s in steps], [r.station.id for r in routes]] for steps, routes in f.lines()]} for f in flows],
        "names": trial.step_names(flows), "tried": tried,
        "open": [[next_open(ms, s) for s in network.steps] for ms in case["moments"]],
        "spans": [span_text(ms) for ms in case["spans"]], "clocks": [trial.day_clock(a, b) for a, b in case["clocks"]],
    }


COMMANDS = {"deliveries": deliveries, "clouds": clouds, "track": track, "shapes": shapes, "plan": plan, "squint": squint, "outages": outages, "catalog": catalog, "misc": misc, "modes": modes}


def main():
    data = json.load(sys.stdin)
    print(json.dumps(clean([COMMANDS[c["cmd"]](c) for c in data]), ensure_ascii=False))


if __name__ == "__main__":
    main()
