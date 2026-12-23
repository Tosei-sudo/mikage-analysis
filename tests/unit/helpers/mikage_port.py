"""
MIKAGE（QGIS_SKYWATCH）の計算に同じ入力を通す（ページに移した計算が MIKAGE と同じ答えを出すかを単体テストが比べる）。
標準入力の JSON → 標準出力の JSON。カレントディレクトリは QGIS_SKYWATCH（mikage を import する）。

入力: {"trends": [{rows: [[鍵, ms]], unit, end}], "steps": [[ms…]], "grids": [{w, h} | {x, y, size} | {key, size}],
       "parts": [{plan, records: [{id, object_id, object_name, kind, t, parts: [{id, name, state, angle, value, pos}]}],
                  part, unit, start, end}],
       "rails": [{plan, front, at: [位置…]}],
       "plans": [{plan, angles: [度 | null], at: [位置 | null]}]}
"""
import json
import sys

from mikage.core import dashboard as d
from mikage.core.obs.model import Observation
from mikage.core.obs.part_stats import now_table, part_board, part_changes
from mikage.core.obs.parts import PartValue, end_names, plan_of, pos_text


def trend(t):
    return {"key": t.key, "counts": t.counts, "normal": t.normal, "spread": t.spread, "score": t.score, "surge": t.surge}


def record(r):
    parts = tuple(PartValue(p.get("id", ""), p["name"], p.get("state", ""), p.get("angle"), p.get("value"), p.get("pos")) for p in r.get("parts", []))
    return Observation(r["id"], "img", "img", r["t"], r.get("object_id", ""), r.get("object_name", ""), r.get("kind", ""), "",
                       True, "", 139.7, 35.3, r["t"], r["t"], parts=parts)


def value(v):
    return None if v is None else {"state": v.state, "angle": v.angle, "value": v.value, "pos": v.pos}


def parts(c):
    defs = plan_of(c["plan"]).recorded()
    recs = [record(r) for r in c["records"]]
    part = next(p for p in defs if p.name == c["part"])
    b = part_board(recs, part, c.get("unit", "day"), c.get("start"), c.get("end"))
    return {
        "board": {"starts": b.starts, "states": b.states, "counts": b.counts, "trends": [trend(t) for t in b.trends],
                  "changes": [[x.record.id, x.part, x.what] for x in b.changes], "things": b.things, "records": b.records},
        "changes": [[x.record.id, x.part, x.what] for x in part_changes(recs, defs, c.get("start"))],
        "now": [{"thing": r.thing, "name": r.name, "record": r.record.id,
                 "values": {k: value(v) for k, v in r.values.items()}, "changes": r.changes}
                for r in now_table(recs, defs, c.get("start"), c.get("end"))],
    }


def rail(r):
    return [{"name": p.name, "along": [p.along(x) for x in r["at"]], "places": p.places(), "at": [p.place_at(x) for x in r["at"]],
             "text": [pos_text(x, p) for x in r["at"]], "ends": end_names(p, r["front"])} for p in plan_of(r["plan"]).parts if p.moves]


def plan(c):
    p = plan_of(c["plan"]).laid_out()
    return {"at": [list(d.at) for d in p.parts], "bounds": list(p.bounds()),
            "tips": [[list(d.tip(a, x)) for a, x in zip(c["angles"], c["at"])] for d in p.parts if d.turns]}


def grid(g):
    if "w" in g:
        return d.grid_size(g["w"], g["h"])
    if "x" in g:
        return d.grid_key(g["x"], g["y"], g["size"])
    return d.grid_label(g["key"], g["size"], True)


def main():
    ask = json.load(sys.stdin)
    out = {
        "trends": [dict(zip(("starts", "list"), (s, [trend(t) for t in ts])))
                   for s, ts in (d.trends([tuple(r) for r in c["rows"]], c["unit"], end=c.get("end")) for c in ask.get("trends", []))],
        "steps": [d.trend_step(times) for times in ask.get("steps", [])],
        "grids": [grid(g) for g in ask.get("grids", [])],
        "parts": [parts(c) for c in ask.get("parts", [])],
        "rails": [rail(r) for r in ask.get("rails", [])],
        "plans": [plan(c) for c in ask.get("plans", [])],
    }
    json.dump(out, sys.stdout, ensure_ascii=False)


main()
