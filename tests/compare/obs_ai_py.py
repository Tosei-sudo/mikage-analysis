"""
比べるテスト（tests/compare/obs-new-ai.test.ts）の Python 側: 乱数の「AI の結果と対象物の照合」を MIKAGE の窓口の答え
（mikage/core/dash_inputs/obs_ai.py の look）にし、同じ照合を観測記録ドック（mikage/ui/obs_dock の ai.py・form.py）の「出どころ」・
上の行の言葉・要確認の順（core/ai/review.py の queue）・フォームに出る値にする。画面は代わりのもの（no_qt.py）で動かす。
"""
import json
import os
import sys
import types
from dataclasses import replace

sys.path.insert(0, os.environ["MIKAGE_DIR"])

import no_qt  # noqa: E402,F401
from mikage.core.ai import review  # noqa: E402
from mikage.core.ai_match import Row, look_of  # noqa: E402
from mikage.core.ai_results import AiResult, AiResultSource, import_entry  # noqa: E402
from mikage.core.dash_inputs import obs_ai  # noqa: E402
from mikage.core.obs.api import CarryOver, FormValues, Observation  # noqa: E402
from mikage.core.obs.continuation import Continuation, ContinueOption, Rule  # noqa: E402
from mikage.core.obs.ai_origin import score_text  # noqa: E402
from mikage.ui.obs_dock import ai as dock_ai  # noqa: E402
from mikage.ui.obs_dock import form as dock_form  # noqa: E402


class Field(no_qt.Stub):
    """文字を入れる欄。"""

    def __init__(self):
        self.said = ""

    def setText(self, text):
        self.said = text


class Book(no_qt.Stub):
    label = "観測記録"

    def __init__(self, kinds):
        self.kinds, self.last, self.current = kinds, FormValues(), None

    def kind_problem(self, kind):
        return "" if kind in self.kinds else "分類なし"

    def unclassed(self, o):
        return bool(self.kind_problem(o.kind))


class Env:
    def __init__(self, book):
        self.book = book

    def run(self, _label, work, read=False):
        return work(self.book)


class Ask:
    """窓口への頼み（照合は読まずに、テストのものを使う）。"""

    def __init__(self, book):
        self.env, self.kept, self.held = Env(book), {}, book

    def need(self, *_a):
        pass

    def shows(self, *_a):
        return True

    def config(self):
        return types.SimpleNamespace()

    def book(self):
        return self.held


def thing_of(d):
    return Observation(id=f"R-{d['id']}", image_id="A", image_name="A", image_time=0, object_id=d["id"], object_name=d["name"], kind=d["kind"], activity=d["activity"],
                       present=True, note=d["note"], lon=d["lon"], lat=d["lat"], created_at=0, updated_at=0, confidence=d["confidence"], length=d["length"],
                       width=d["width"], heading=d["heading"], member_id=d["member"])


class Feed:
    """観測記録ドックが読む AI の結果。"""

    status, reading, building_at = "", False, {}

    def __init__(self, case, rows, results, source):
        self.least, self.sure, self.problems, self.total = case["least"], case["sure"], case["problems"], case["below"] + len(rows)
        self.rows, self.entries, self.of = [(source, r) for r in results], [x.entry for x in rows], rows
        self.check = case["check"]

    def seen(self, row):
        return self.entries[row]

    def option(self, row, thing):
        c = self.of[row].continued
        return next((o for o in c.options if o.object_id == thing), None) if c is not None else None

    def checks(self):
        return self.check is not None


class Dock(no_qt.Stub):
    """観測記録ドックの代わり。ドックは部分（form_part・ai_part…、mikage/ui/obs_dock/part.py）に分かれているが、ここではどの部分もこの 1 つが兼ねる。"""

    def __getattr__(self, name):
        return self if name == "dock" or name.endswith("_part") else super().__getattr__(name)


def dock_of(book, look, feed, things):
    dock = Dock()
    dock.book, dock.feed = book, feed
    dock.refused = lambda: False
    dock.ai_now = lambda: look
    dock.ai_lists = lambda: True
    dock.ai_new_shown = lambda view=True: look.new
    dock._ai_chosen = lambda: []
    dock.carry_now = ([CarryOver(o, "before") for o in things], [], "")
    dock._a_class = lambda kind: dock_form.FormPart._a_class(dock, kind)
    dock._fill_measures = lambda *of: dock_form.FormPart._fill_measures(dock, *of)
    dock.fill_confidence = lambda v: dock.confidence.setText(v)
    dock.measuring = False
    for name in ("ai_label", "length_input", "width_input", "heading_input", "object_input", "kind_input", "activity_input", "note_input", "quantity_input", "origin_text",
                 "confidence"):
        setattr(dock, name, Field())
    return dock


def form(dock, entry, source):
    dock_form.FormPart.open_form(dock, entry.lon, entry.lat, source=source, found=entry)
    return {k: getattr(dock, f).said for k, f in (("object", "object_input"), ("kind", "kind_input"), ("activity", "activity_input"), ("note", "note_input"),
                                                  ("confidence", "confidence"), ("length", "length_input"), ("width", "width_input"), ("heading", "heading_input"))} \
        | {"at": list(dock.pending[:2]), "origin": dock.origin_text.said}


def answer(case, kinds):
    book = Book(kinds)
    source = AiResultSource(label="外部の検出", url="https://x.jp/FeatureServer/0", fields={"imageId": "IMAGE_ID"})
    things = [thing_of(d) for d in case["things"]]
    by_id = {o.object_id: o for o in things}
    results, rows, reads = [], [], []
    for i, d in enumerate(case["results"]):
        r = AiResult(source="外部の検出", oid=i, key=str(i), image_id="B", cls=d["cls"], score=d["score"], model=d["model"], detected_at=None, name=d["name"], kind=d["kind"],
                     activity=d["activity"], length=d["length"], heading=d["heading"], note=d["note"], geometry=None, attributes={}, width=d["width"],
                     confidence=d["confidence"])
        entry = import_entry(r, source, d["lon"], d["lat"])
        options = [ContinueOption(by_id[o["object"]], o["distance"], 0.0, True, o["reasons"], None if o["rule"] is None else Rule(label=o["rule"], default=not o["rule"]))
                   for o in d["options"]]
        here = replace(by_id[d["here"]], image_id="B") if d["here"] else None
        rows.append(Row(r.tag, entry, r.score, bool(d["done"]), here=here, continued=Continuation(d["tier"], options) if options and here is None else None, pick=d["pick"],
                        check=case["check"]))
        results.append(r)
        reads.append(obs_ai.Read(source, r, (d["lon"], d["lat"], d["length"], d["width"]), None, None))
    look = look_of(book, rows, things, [], not case["why"], case["sure"])
    recorded = {r.tag for r, d in zip(results, case["results"]) if d["done"] == "記録"}
    rejected = {r.tag for r, d in zip(results, case["results"]) if d["done"] == "誤検出"}
    found = obs_ai.Found(reads, rows, look, [CarryOver(o, "before") for o in things], [d["cls"] for d in case["results"]], case["below"] + len(rows), recorded, rejected)
    ask = Ask(book)
    obs_ai.target_of = lambda *_a: types.SimpleNamespace(image=types.SimpleNamespace(id="B", file=""), files=[])
    obs_ai.result_sources = lambda *_a: [source]
    obs_ai.rules_for = lambda *_a: types.SimpleNamespace(check_score=case["check"])
    obs_ai.results = lambda *_a: obs_ai.Results(reads, case["problems"])
    obs_ai.can_record = lambda *_a: case["why"]
    obs_ai.beside = lambda *_a: found
    read = obs_ai.look(ask, {"image": "B", "ai": {"least": case["least"], "sure": case["sure"]}})
    feed = Feed(case, rows, results, source)
    dock = dock_of(book, look, feed, things)
    dock_ai.AiPart.render_ai_bar(dock)
    listed = set(look.matched.values()) | set(look.new)
    return {"read": read, "bar": dock.ai_label.said, "origins": {o.object_id: list(dock_ai.AiPart.ai_origin(dock, o)) for o in things},
            "queue": [results[i].tag for i in review.queue(results, recorded, rejected, case["sure"]) if i in listed],
            "new": {rows[i].tag: form(dock, rows[i].entry, None) for i in look.new},
            "again": {o: form(dock, rows[i].entry, by_id[o]) for o, i in look.matched.items()}}


if __name__ == "__main__":
    given = json.load(sys.stdin)
    json.dump({"cases": [answer(c, given["kinds"]) for c in given["cases"]], "scores": [score_text(x) for x in given["scores"]],
               "least": dock_ai.LEAST_CHOICES, "sure": dock_ai.SURE_CHOICES, "first": review.SURE_SCORE, "ask": dock_ai.ASK_OVER, "most": obs_ai.MOST_AT_ONCE},
              sys.stdout, ensure_ascii=False)
