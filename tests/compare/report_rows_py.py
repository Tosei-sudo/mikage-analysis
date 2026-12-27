"""
比べるテスト（tests/compare/report-rows.test.ts）の Python 側: ArcGIS の答えの形の行を、MIKAGE の観測記録・不可範囲の読み方
（mikage/core/obs/stores.py の EsriObservationStore・EsriAreaStore）と、確度の段階の読み方・報告書の機密区分（core/obs/report.py）に通す。
"""
import json
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from mikage.core import classification  # noqa: E402
from mikage.core.esri import LayerInfo  # noqa: E402
from mikage.core.obs.areas import AreaStoreConfig  # noqa: E402
from mikage.core.obs.model import ObservationStoreConfig, ObservationVocabulary, vocabulary_of  # noqa: E402
from mikage.core.obs.report import ReportOptions, ReportSelection, report_level  # noqa: E402
from mikage.core.obs.stores import EsriAreaStore, EsriObservationStore  # noqa: E402


class Client:
    """レイヤーの情報と行を返すだけの偽のサーバー。"""

    def __init__(self, info, features):
        self.info, self.features = LayerInfo(info), features

    def layer_with(self, *_args):
        return self.info

    def query_all(self, *_args, **_kw):
        return self.features


def obs(o):
    return {"id": o.id, "imageId": o.image_id, "imageName": o.image_name, "imageTime": o.image_time, "objectId": o.object_id, "objectName": o.object_name,
            "kind": o.kind, "activity": o.activity, "present": o.present, "note": o.note, "lon": o.lon, "lat": o.lat, "createdAt": o.created_at,
            "deletedAt": o.deleted_at, "confidence": o.confidence, "recordedBy": o.recorded_by, "unseen": o.unseen, "quantity": o.quantity, "level": o.level}


def area(a):
    return {"id": a.id, "imageId": a.image_id, "imageName": a.image_name, "imageTime": a.image_time, "note": a.note, "createdAt": a.created_at,
            "deletedAt": a.deleted_at, "recordedBy": a.recorded_by, "unseen": a.unseen, "level": a.level}


def run(case):
    if "vocabulary" in case:
        v = vocabulary_of(case["vocabulary"], []) if case["given"] else ObservationVocabulary()
        return [c.label for c in v.confidences]
    classification.use(classification.classification_of(case["classification"], []))
    records = EsriObservationStore(ObservationStoreConfig("記録", "https://x/FeatureServer/0"), Client(case["info"], case["records"])).load()
    areas = EsriAreaStore("範囲", AreaStoreConfig("https://x/FeatureServer/1"), Client(case["areaInfo"], case["areas"])).load()
    shown = [a for a in areas if a.unseen]
    level = [report_level(ReportSelection(records, [], shown), ReportOptions(areas=with_areas, map=False)) for with_areas in (True, False)]
    return {"records": [obs(o) for o in records], "areas": [area(a) for a in areas], "level": [m and m.name for m in level]}


if __name__ == "__main__":
    json.dump([run(c) for c in json.load(sys.stdin)], sys.stdout, ensure_ascii=False)
