"""
比べるテスト（tests/compare/obs-flow.test.ts）の Python 側: 観測記録の並びを MIKAGE の流れ（mikage/core/obs/flows.py の flows・away_ids）に、
2 点の並びを距離（core/obs/geo.py の get_distance）に通す。切り出しの窓口（core/dash_views/obs_flow.py）が受け取れる範囲も返す。
"""
import json
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from mikage.core.dash_views.obs_flow import SIZES, SPANS, STRETCHES  # noqa: E402
from mikage.core.obs.flows import MOVE_METRES, away_ids, flows, living  # noqa: E402
from mikage.core.obs.geo import get_distance, km_text  # noqa: E402
from mikage.core.obs.model import Observation  # noqa: E402


def record(d):
    return Observation(id=d["id"], image_id=d["image"], image_name=d["image"], image_time=d["t"], object_id=d["object"], object_name=d["name"], kind=d["kind"],
                       activity=d["activity"], present=d["present"], note="", lon=d["lon"], lat=d["lat"], created_at=d["created"], updated_at=d["created"],
                       deleted_at=d["deleted"], unseen=d["unseen"])


def flow(f, away):
    """流れの 1 つ。記録ごとに、状態と、前に見えた記録からの距離。"""
    rows, before = [], None
    for o in f.observations:
        state = "不可" if o.unseen else "在" if o.present else "不在" if o.id in away else "消失"
        rows.append([o.id, state, o.activity if o.present else "", get_distance((before.lon, before.lat), (o.lon, o.lat)) if before and o.present else None])
        before = o if o.present else before
    return {"who": f.object_id, "name": f.name, "kind": f.kind, "last": f.last, "distance": f.distance, "seen": f.seen, "records": rows,
            "steps": sum(1 for s in f.steps if s.moved is not None and s.moved > MOVE_METRES)}


def main():
    given = json.load(sys.stdin)
    out = []
    for case in given["cases"]:
        records = living([record(d) for d in case])
        away = away_ids(records)
        out.append([flow(f, away) for f in flows(records)])
    far = [get_distance(a, b) for a, b in given["pairs"]]
    json.dump({"cases": out, "far": far, "words": [km_text(m) for m in far], "move": MOVE_METRES, "sizes": SIZES, "spans": SPANS, "stretches": STRETCHES},
              sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
