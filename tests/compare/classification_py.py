"""
比べるテスト（tests/compare/classification.test.ts）の Python 側: 標準入力の JSON（設定ファイルの classification・画像カタログの securityLevel と、聞く表・
区分の文・画像カタログの行・表示の上限）を MIKAGE の mikage/core/classification.py に通し、読めなかったところ・区分・表ごとの区分・画面の区分・印・行の区分・上限までに入る区分を返す。
"""
import json
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from mikage.core import classification as c  # noqa: E402

WORDS = ("name", "en", "code")


def entry(x):
    return {"name": x.name, "mark": x.mark, "rank": x.rank, "code": x.code, "en": x.en, "value": x.value, "said": [x.said(w) for w in WORDS]}


def marking(m):
    return None if m is None else {
        "name": m.name, "mark": m.mark, "value": m.value, "color": m.color, "note": m.note, "rank": m.rank, "shown": m.shown, "ink": m.ink, "line": m.line,
        "said": [[m.said(w, part) for part in ("", "level", "category")] for w in WORDS],
    }


def run(case: dict) -> dict:
    problems: list = []
    s = c.classification_of(case["settings"], problems)
    c.use(s)
    at, said_words = "imageCatalogs[0].securityLevel", []
    words = c.words_of(case["wordsSetting"], said_words, at, case["level"], case["category"])
    roles = {k: v for k, v in (("id", "IMG_ID"), ("securityLevel", case["level"]), ("securityCategory", case["category"])) if v}
    name = lambda m: None if m is None else m.name  # noqa: E731
    says = c.row_says(c.analysis_roles(roles, words), words, s)
    return {
        "problems": problems,
        "levels": [entry(v) for v in s.levels],
        "categories": [entry(v) for v in s.categories],
        "tables": [marking(s.of_table(t)) for t in case["tables"]],
        "highest": marking(s.of_tables(*case["tables"])),
        "screen": marking(s.screen()),
        "named": [marking(s.named(n)) for n in case["names"]],
        "labels": [c.label(n) for n in case["names"]],
        "files": [c.file_name("結果.csv", s.named(n)) for n in case["names"]],
        "items": [name(s.of_item(t, n)) for t in case["tables"] for n in case["names"]],
        "images": [name(s.of_image(n)) for n in case["names"]],
        "values": [words.value_of(row.get, s) for row in case["rows"]],
        "reads": None if says is None else [dict(says.columns), list(says.reads)],
        "rows": None if says is None else [says.of(row.get) for row in case["rows"]],
        "wordsProblems": [*said_words, *c.words_problems(s, words, at)],
        "allowed": [[c.cap_of(cap).allows(m) for m in [*map(s.of_table, case["tables"]), *map(s.named, case["names"])]] for cap in case["caps"]],
    }


if __name__ == "__main__":
    sys.stdout.write(json.dumps([run(x) for x in json.load(sys.stdin)], ensure_ascii=False))
