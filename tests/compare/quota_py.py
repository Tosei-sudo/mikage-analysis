"""
比べるテスト（tests/compare/quota.test.ts）の Python 側: 年間撮像上限の場面を MIKAGE に通す。

- ask なし: ページに渡す上限の形（core/dash_inputs/quota.py の _quota_value）
- ask = "move": 配分の移動（core/request/quota.py の plan_move）と、書いた後に数え直した残り
- ask = "set": 配分の設定（plan_set）
"""
import json
import os
import sys
from datetime import date

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from mikage.core.dash_inputs.quota import _quota_value  # noqa: E402
from mikage.core.request.quota import ShareError, plan_move, plan_set  # noqa: E402

from request_py import quota_data_of  # noqa: E402


def usages_of(case, after=None):
    day = date.fromisoformat(case["start"])
    data = quota_data_of(case["quotas"])
    if after is not None:
        given, of = data.quotas[case["at"]], data.shares_of
        data.shares_of = lambda q, w: {**of(q, w), **after} if q is given else of(q, w)
    return day, data.usages(day)


def run(case):
    day, usages = usages_of(case)
    if "ask" not in case:
        return [_quota_value(u, day, case["teams"], True) for u in usages]
    u = usages[case["at"]]
    names = [t["name"] for t in case["teams"]]
    try:
        after = plan_move(u, case["from"], case["to"], case["scenes"], names) if case["ask"] == "move" else plan_set(u, case["wanted"], names)
    except ShareError as error:
        return {"problem": str(error)}
    if case["ask"] == "set":
        return {"after": after}
    again = usages_of(case, after)[1][case["at"]]
    return {"after": after, "left": {p.team: p.remaining for p in again.teams}}


if __name__ == "__main__":
    json.dump([run(c) for c in json.load(sys.stdin)], sys.stdout, ensure_ascii=False)
