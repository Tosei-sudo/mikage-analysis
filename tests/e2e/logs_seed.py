"""
ログ分析の e2e（tests/e2e/logs.test.ts）の材料: 模擬サーバー（--server-logs --whole-digits PIXEL_Y=5 --clock-ahead 42）へ実際に保存を送って
断られ、MIKAGE の監査ログを 2 台分（この PC と、時計が 10 秒遅れた PC-02）残し、共有フォルダへ送る。「MIKAGE のバージョン」のために、
起動の行（この PC は新しいもの、PC-02 は 3 日古いもの、3 日前に使った PC-03 は日時なし）も残す。
使い方: MIKAGE_DIR=… python3 logs_seed.py <模擬サーバーの設定ファイル> <作る設定ファイル> <この PC の監査ログのフォルダ> <共有フォルダ>
"""
import json
import os
import sys
import tempfile
import time

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from mikage.core import audit, server_clock  # noqa: E402
from mikage.core.analysis_server import _ask_directly  # noqa: E402
from mikage.core.audit import AuditLog, AuditSettings  # noqa: E402
from mikage.core.config import load_jsonc, read_config_file  # noqa: E402
from mikage.core.esri import EsriClient, EsriError  # noqa: E402

#: PC-02 の時計の遅れ（秒）。
BEHIND = 10.0


def rows(*ys: float) -> list:
    return [{"attributes": {"OBS_ID": f"log-{y}", "PIXEL_X": 2310.25, "PIXEL_Y": y, "NOTE": "確認用のメモ"}} for y in ys]


def main() -> None:
    source, target, here, shared = sys.argv[1:5]
    with open(source, encoding="utf-8-sig") as f:
        raw = load_jsonc(f.read())
    raw["auditLog"] = {"folder": os.path.join(shared, "{computer}")}
    with open(target, "w", encoding="utf-8") as f:
        json.dump(raw, f, ensure_ascii=False)
    config, _problems = read_config_file(target)
    url = config.observation_stores[0].url
    host = server_clock.host_of(url)
    client = EsriClient(lambda address, form: json.dumps(_ask_directly(address, form)).encode())
    settings = AuditSettings(folder=raw["auditLog"]["folder"])

    def save(*ys: float) -> None:
        try:
            client.apply_edits(url, adds=rows(*ys))
        except EsriError:
            pass

    for _ in range(12):  # サーバーの時計の差を測る
        client.ask(url, {})
        time.sleep(0.07)
    ahead = server_clock.offset(host).seconds

    # この PC（佐藤）: 画像を開く → 2 回断られ、画面にも出る。依頼の読み取りは応答なし
    mine = AuditLog(here, settings, session="here-1", user="sato", computer=audit.computer_name())
    audit.set_log(mine)
    now = time.time
    mine.write([(now(), "session", "start", {"result": "ok", "detail": {"plugin": "0.4.0.20261224093000", "qgis": "3.34.4-Prizren"}}),
                (now(), "session", "clock", {"result": "ok", "detail": {"offsets": {host: round(ahead, 2)}}}),
                (now(), "open", "image", {"target": "IMG-001", "result": "ok"})])
    save(157587.99, 12.5)
    mine.write_queued()
    mine.write([(now(), "error", "message", {"result": "error", "error": "観測記録の保存に失敗: Unable to complete operation.", "detail": {"level": "critical"}})])
    time.sleep(0.5)
    save(203456.5)
    mine.write_queued()
    mine.write([(now(), "error", "task", {"result": "error", "target": "撮像依頼の読み取り", "error": "サーバーが混雑・応答なし［E102］", "detail": {"repeated": 3}})])
    assert not mine.send(now()).error

    # PC-02 の失敗がいちばん新しく並ぶように、時計の差の見積もりの誤りより長く空ける（答えの Date は秒までなので、答えが 1 つなら ±0.5 秒）
    time.sleep(1.5)

    # PC-02（鈴木）: 時計が 10 秒遅れ。同じ理由で断られる
    with tempfile.TemporaryDirectory() as tmp:
        audit.set_log(None)
        kept = AuditLog(os.path.join(tmp, "a"), settings, session="there-1", user="suzuki", computer="PC-02")
        audit.set_log(kept)
        save(188000.0)
        audit.set_log(None)
        kept.write_queued()
        name = next(n for n in os.listdir(os.path.join(tmp, "a")) if n.endswith(".jsonl"))
        with open(os.path.join(tmp, "a", name), encoding="utf-8") as f:
            line = json.loads(f.readlines()[-1])
        other = AuditLog(os.path.join(tmp, "b"), settings, session="there-2", user="suzuki", computer="PC-02")
        fields = {k: line[k] for k in ("target", "result", "count", "ids", "detail", "error") if k in line}
        other.write([(now() - BEHIND - 2, "session", "start", {"result": "ok", "detail": {"plugin": "0.4.0.20261221093000", "qgis": "3.34.4-Prizren"}}),
                     (now() - BEHIND - 1, "session", "clock", {"result": "ok", "detail": {"offsets": {host: round(ahead + BEHIND, 2)}}}),
                     (now() - BEHIND, "edit", "add", fields)])
        assert not other.send(now()).error

        # PC-03（田中）: 3 日前に使った、日時のないバージョン
        before = now() - 3 * 86400
        old = AuditLog(os.path.join(tmp, "c"), settings, session="there-3", user="tanaka", computer="PC-03")
        old.write([(before, "session", "start", {"result": "ok", "detail": {"plugin": "0.4.0", "qgis": "3.34.4-Prizren"}}),
                   (before + 60, "open", "image", {"target": "IMG-002", "result": "ok"})])
        assert not old.send(before + 120).error


main()
