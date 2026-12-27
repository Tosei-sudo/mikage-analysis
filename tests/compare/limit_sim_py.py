"""
比べるテスト（tests/compare/limit-sim.test.ts）の Python 側: 乱数の場面を MIKAGE の「上限シミュレーション」の画面
（mikage/ui/limit_sim_dialog.py）に通す。画面は代わりのもの（no_qt.py）で、表に書かれた文字と色、状態の行を返す。
"""
import json
import os
import sys
import types
from datetime import date

sys.path.insert(0, os.environ["MIKAGE_DIR"])

import no_qt  # noqa: E402
from mikage.core.request.api import QuotaData  # noqa: E402
from mikage.core.request.systems import export_systems_of  # noqa: E402
from mikage.ui import limit_sim_dialog as dialog  # noqa: E402

from request_py import history_of, quota_data_of, request_of, sat_of  # noqa: E402

Checked, Unchecked = no_qt.Qt.CheckState.Checked, no_qt.Qt.CheckState.Unchecked
BAD, GOOD = "#b91c1c", "#16a34a"


class Label(no_qt.Stub):
    made: list = []

    def __init__(self, text="", *_a):
        self.said = text
        Label.made.append(text)

    def setText(self, text):
        self.said = text


class Spin(no_qt.Stub):
    def setRange(self, lo, hi):
        self.range = [lo, hi]

    def setValue(self, n):
        self.now = n

    def value(self):
        return self.now


def at_once(_title, work, done, _failed):
    """仕事をその場で済ませる run_task。"""
    done(work(types.SimpleNamespace(isCanceled=lambda: False, check=lambda: None, progress=lambda _n: None)))


dialog.QLabel, dialog.QSpinBox, dialog.run_task = Label, Spin, at_once
# 軌道・障害情報は比べない（tests/compare/request-passes・outages）: パスなしで割り当てる。
dialog.attach = lambda sats, *_a: sats
dialog.run_passes = lambda *_a: None


def cells(table):
    return [[table.item(r, c).text() for c in range(1 + max(col for _row, col in table.cells))] for r in range(table.rowCount())]


def answer(case):
    systems = export_systems_of(case["systems"], [])
    problem = case["problem"]
    context = types.SimpleNamespace(config=types.SimpleNamespace(request_exports=systems, cloud_forecast=None), esri=lambda: None,
                                    read_outages=lambda *_a: ([], problem))
    sim = dialog.LimitSimDialog(context, None, None, date.fromisoformat(case["start"]))
    given = [[sim.systems.item(r, 0).checkState() == Checked, *row[1:]] for r, row in enumerate(cells(sim.systems) if systems else [])]
    for r, typed in enumerate(case["typed"][:len(systems)]):
        sim.systems.item(r, 0).setCheckState(Checked if typed["use"] else Unchecked)
        for c, text in enumerate(typed["texts"], start=2):
            if text is not None:
                sim.systems.item(r, c).said = text
    changes = sim.changes()
    sim.chosen_start = lambda: date.fromisoformat(case["start"])
    sim.days.setValue(case["days"])
    sim.data = ([request_of(d) for d in case["requests"]], [history_of(d) for d in case["history"]], [sat_of(d) for d in case["sats"]])
    sim.quotas = quota_data_of(case["quotas"]) if case["quotas"] else QuotaData()
    sim.weather.isChecked = lambda: False
    sim._simulate(case["notes"])
    color = [sim.summary.item(r, 3).color for r in range(sim.summary.rowCount())]
    return {"rows": given, "changes": {k: [v.enabled, v.count, v.scenes, v.quota] for k, v in changes.items()}, "status": sim.status.said,
            "summary": cells(sim.summary), "worse": [{BAD: True, GOOD: False}[c.color.name] if c is not None else None for c in color],
            "days": cells(sim.daily), "expired": cells(sim.expired) if sim.expired.rowCount() else []}


if __name__ == "__main__":
    given = json.load(sys.stdin)
    Label.made.clear()
    empty = dialog.LimitSimDialog(types.SimpleNamespace(config=types.SimpleNamespace(request_exports=[], cloud_forecast=None)), None, None, date(2026, 12, 1))
    json.dump({"hint": Label.made[0], "days": empty.days.value(), "range": empty.days.range, "cases": [answer(c) for c in given],
               "columns": [dialog.SYSTEM_COLUMNS, dialog.DAY_COLUMNS, dialog.EXPIRED_COLUMNS]}, sys.stdout, ensure_ascii=False)
