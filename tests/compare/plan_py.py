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
from mikage.core.plan.satellites import GroundStation, SatelliteSpec, satellite_catalog_of, satellite_of  # noqa: E402
from mikage.core.plan.targets import cells_of  # noqa: E402
from mikage.core.plan.weather import apply_clouds, cloud_at, CloudSeries, forecast_urls, key_of, CloudForecastConfig  # noqa: E402
from mikage.core.plan.names import plain  # noqa: E402
from mikage.core.plan.modes import DEFAULT_MODE_LINK_FIELDS, link_problems, mode_link_of, sensor_catalog_of, sensor_mode_of, with_modes  # noqa: E402
from mikage.core.plan.scene import ground_state_at, pass_shapes  # noqa: E402
from mikage.core.cloud_cover import map_grid  # noqa: E402
from mikage.core.plan.track import (  # noqa: E402
    reach_angles, satellite_track, step_for, tick_minutes, track_rows, track_shapes, track_ticks, wrap_line, wrap_polygon,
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
        stations=[GroundStation(s["name"], s["lon"], s["lat"], s["minElevation"]) for s in d.get("stations") or []],
        azimuth=tuple(az) if az else None, squintSpans=bool(d.get("squintSpans")),
    )


def op_json(op):
    out = {k: getattr(op, k) for k in (
        "satellite", "target", "time", "offNadir", "incidence", "elevation", "side", "ascending", "sunElevation", "range", "width",
        "strips", "length", "frames", "coverage", "window", "along", "tleAge", "azimuth", "satEcef", "orbitRadius", "downlink", "cloud",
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


COMMANDS = {"clouds": clouds, "track": track, "shapes": shapes, "plan": plan, "squint": squint, "outages": outages, "catalog": catalog, "misc": misc, "modes": modes}


def main():
    data = json.load(sys.stdin)
    print(json.dumps(clean([COMMANDS[c["cmd"]](c) for c in data]), ensure_ascii=False))


if __name__ == "__main__":
    main()
