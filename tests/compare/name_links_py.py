"""
比べるテスト（tests/compare/name-links.test.ts）の Python 側: 標準入力の JSON（設定ファイルの並び）を MIKAGE の設定の読み込みに通し、
名前の横の ID で指す表のつながり（mikage/core/config_links.py）を返す。
"""
import json
import os
import sys

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from mikage.core.config import parse_config  # noqa: E402
from mikage.core.config_links import links_of  # noqa: E402


def entry(x):
    return {"url": x.url, "id": x.id, "names": list(x.names), "to": {"url": x.to.url, "id": x.to.id, "names": list(x.to.names)}, "many": x.many, "typed": x.typed}


# inside（ダッシュボードの共有先の JSON の中のチーム）は、MIKAGE が答えてページは読まない
json.dump([[entry(x) for x in links_of(parse_config(cfg)[0]) if not x.inside] for cfg in json.load(sys.stdin)], sys.stdout, ensure_ascii=False)
