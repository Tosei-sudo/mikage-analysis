"""
比べるテスト（tests/compare/report.test.ts）の Python 側: 標準入力の JSON（場面の並び: 記録・不可範囲・報告書の選び方・欄）を
MIKAGE の mikage/core/obs/report.py（select_for_report・report_html・report_file_name）に通し、HTML とファイル名を返す。
TS 側（src/obs/report.ts）にも同じ場面を通して、同じ HTML かを比べる。値の名前は TS の名前（camelCase）。
日時はその PC の時刻（テストは TZ=Asia/Tokyo で動かす）。
"""
import json
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from mikage.core.obs.areas import ObsArea  # noqa: E402
from mikage.core.obs.model import ConfidenceLevel, Observation  # noqa: E402
from mikage.core.classification import Category, Level, Marking  # noqa: E402
from mikage.core.obs.report import ReportContext, ReportOptions, report_file_name, marked_page, report_html, select_for_report  # noqa: E402


def observation(d: dict) -> Observation:
    return Observation(
        id=d["id"], image_id=d["imageId"], image_name=d["imageName"], image_time=d["imageTime"], object_id=d["objectId"],
        object_name=d["objectName"], kind=d["kind"], activity=d["activity"], present=d["present"], note=d["note"],
        lon=d["lon"], lat=d["lat"], created_at=d["createdAt"], updated_at=d["createdAt"], deleted_at=d["deletedAt"],
        confidence=d["confidence"], recorded_by=d["recordedBy"], unseen=d["unseen"], quantity=d["quantity"],
    )


def area(d: dict) -> ObsArea:
    return ObsArea(
        id=d["id"], image_id=d["imageId"], image_name=d["imageName"], image_time=d["imageTime"],
        ring=[[0, 0], [1, 0], [1, 1], [0, 0]], note=d["note"], created_at=d["createdAt"], updated_at=d["createdAt"],
        deleted_at=d["deletedAt"], recorded_by=d["recordedBy"], unseen=d["unseen"],
    )


def run(case: dict) -> dict:
    o = case["options"]
    options = ReportOptions(title=o["title"], start=o["start"], end=o["end"], kind=o["kind"], confidence=o["confidence"],
                            map=o["map"], flows=o["flows"], areas=o["areas"], records=o["records"])
    levels = [ConfidenceLevel(x) for x in case["levels"]]
    selection = select_for_report([observation(x) for x in case["records"]], [area(x) for x in case["areas"]], options, levels)
    c = case["context"]
    context = ReportContext(store=c["store"], author=c["author"], made=c["made"], levels=levels, map=c["map"])
    level = Marking(Level(**case["level"]["level"]), tuple(Category(**x) for x in case["level"]["categories"])) if case["level"] else None
    return {"html": marked_page(report_html(selection, options, context), level), "name": report_file_name(o["title"], c["made"])}


if __name__ == "__main__":
    sys.stdout.write(json.dumps([run(c) for c in json.load(sys.stdin)], ensure_ascii=False))
