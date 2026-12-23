"""
比べるテスト（tests/compare/classification.test.ts）の Python 側: 標準入力の JSON（設定ファイルの classification・画像カタログの securityLevel と、聞く表・名前・
値の並び）を MIKAGE の mikage/core/classification.py に通し、読めなかったところ・区分・表ごとの区分・画面の区分・印を返す。
"""
import json
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from mikage.core import classification as c  # noqa: E402


def said(level):
    return None if level is None else {
        "name": level.name, "mark": level.mark, "color": level.color, "note": level.note, "rank": level.rank, "code": level.code, "en": level.en,
        "value": level.value, "inEnglish": level.said("en"), "inCode": level.said("code"),
        "shown": level.shown, "ink": level.ink, "line": level.line,
    }


def run(case: dict) -> dict:
    roles = {"id": "IMG_ID", "securityLevel": "SECURITY_LEVEL"}
    problems: list = []
    s = c.classification_of(case["settings"], problems)
    at, said_words = "imageCatalogs[0].securityLevel", []
    words = c.words_of(case["wordsSetting"], said_words, at)
    name = lambda level: None if level is None else level.name  # noqa: E731
    return {
        "problems": problems,
        "levels": [said(v) for v in s.levels],
        "tables": [name(s.of_table(t)) for t in case["tables"]],
        "highest": name(s.of_tables(*case["tables"])),
        "screen": name(s.screen()),
        "named": [name(s.named(n)) for n in case["names"]],
        "labels": [next((v.name for v in [s.find(n)] if v), str(n or "").strip()) for n in case["names"]],
        "files": [c.file_name("結果.csv", s.named(n)) for n in case["names"]],
        "items": [name(s.of_item(t, n)) for t in case["tables"] for n in case["names"]],
        "images": [name(s.of_image(n)) for n in case["names"]],
        "words": [words.name_of(v) for v in case["words"]],
        "rows": [c.row_label(roles, words, s)(v) if c.row_label(roles, words, s) else v for v in [*case["names"], *case["words"]]],
        "wordsProblems": [*said_words, *c.words_problems(s, words, at)],
    }


if __name__ == "__main__":
    sys.stdout.write(json.dumps([run(x) for x in json.load(sys.stdin)], ensure_ascii=False))
