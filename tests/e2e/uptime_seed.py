"""
「稼働状況」の e2e（tests/e2e/uptime.test.ts）とヘルプの画像の材料: 確かめる PC（scheduled_watch.py）が共有フォルダに残すファイルを、MIKAGE の
決まり（core/uptime の settle・follow・Store）で 30 時間分、5 分おきに作る。サーバーには何も聞かない。
使い方: MIKAGE_DIR=… python3 uptime_seed.py <共有フォルダ> [今の時刻（ミリ秒）]
"""
import os
import sys
import time

sys.path.insert(0, os.environ["MIKAGE_DIR"])

from mikage.core.uptime.states import DAY, HOUR, MINUTE, NOTE, OK, STOP, Seen, follow, settle, work  # noqa: E402
from mikage.core.uptime.store import State, Store  # noqa: E402
from mikage.core.uptime.things import clock  # noqa: E402
from mikage.core.uptime.watch_job import changes  # noqa: E402

PC = "GIS-PC01"
GIS, PORTAL, FILES = "gis.example", "portal.example", "nas"


def looked(now: int, end: int) -> list[Seen]:
    """What one look found, `end` being the last one."""
    left = end - now
    def service(key, name, value, stopped=False):
        why = "Unable to complete operation. (400): ORA-12514: TNS:listener does not currently know of service"
        what = {"place": GIS, "title": f"{name}の読み取りに失敗", "why": why, "affects": "使えなくなる機能: 観測記録・撮像依頼・分担・チケット管理",
                "hints": "ArcGIS Server Manager でサービスが「開始」か。ほかのサービスも同時に止まったなら Oracle が動いているか"} if stopped else {"place": GIS}
        return Seen(f"service:{key}", "arcgis", name, STOP if stopped else OK, "エラー" if stopped else value, needs=2, **what)

    out = [
        Seen("portal", "arcgis", "ポータル", OK, "応答 0.3 秒", place=PORTAL),
        Seen("site", "arcgis", "ArcGIS Server", OK, "応答 0.2 秒", place=GIS),
        service("MIKAGE", "MIKAGE の表（MIKAGE）", "1 件の読み取り 0.4 秒", 12 * HOUR + 15 * MINUTE <= left <= 12 * HOUR + 30 * MINUTE),
        service("CATALOG", "画像カタログ（CATALOG）", "1 件の読み取り 0.6 秒"),
        service("DAILY", "日次の計算（Web ツール）（MikageDaily）", "応答 0.3 秒"),
        Seen(f"certificate:{GIS}", "arcgis", f"サーバー証明書（{GIS}）", OK, "残り 212 日", place=GIS),
        Seen("tables", "arcgis", "属性と編集の可否", OK, "46 件を点検: 問題 0・注意 2"),
    ]
    last = end - 13 * HOUR
    age = now - last
    late = age > 12 * HOUR
    out += [
        Seen("catalog:光学", "images", "衛星画像（光学）", NOTE if late else OK, f"最後の登録 {clock(last, now)}（{max(age, 0) // HOUR} 時間前・上限 12 時間）",
             **({"title": "衛星画像（光学）の登録が上限を超過", "why": f"最後の登録は {clock(last, now)}。12 時間を超えて新しい登録がない",
                 "affects": "新しい画像が画像カタログと新着画像に出ない", "hints": "画像を登録する処理が動いているか。その時間に撮像がなかっただけなら、設定の uptime.imageHours を延ばす"} if late else {})),
        Seen("catalog:SAR", "images", "衛星画像（SAR）", OK, f"最後の登録 {clock(now - 43 * MINUTE, now)}（43 分前・上限 6 時間）"),
        Seen("folder", "images", "画像フォルダ", OK, "接続可・空き 18%（21.4 TB）", place=FILES),
        Seen("results", "jobs", "結果の共有フォルダ", OK, "接続可・空き 41%（3.2 TB）", place=FILES),
    ]
    quiet = left < 90 * MINUTE
    ran = end - 105 * MINUTE if quiet else now - MINUTE
    out += [
        Seen("job:scheduled_follow:GIS-PC02", "jobs", "定期照合", STOP if quiet else OK, f"最後の実行 {clock(ran, now)}（5 分おき）", place="PC GIS-PC02",
             log="終了（6.8 秒）", **({"title": "定期照合が動いていない", "why": f"最後の実行は {clock(ran, now)}。5 分おきの登録なのに、15 分を過ぎても次の実行がない",
                                "affects": "撮像済み・未撮像の判定と、撮像依頼の完了が止まる",
                                "hints": "登録した PC（GIS-PC02）が動いているか。タスク スケジューラの「前回の実行結果」と、ログ follow-20261230.log"} if quiet else {})),
        Seen("job:scheduled_tickets:GIS-PC03", "jobs", "チケットの定期処理", OK, f"最後の実行 {clock(now - 2 * MINUTE, now)}（5 分おき）", place="PC GIS-PC03", log="終了（1.9 秒）"),
        Seen("tle", "orbit", "衛星の TLE", NOTE, "14 日以上前の衛星 3 機（全 41 機）", title="衛星の TLE が古い", why="14 日より古い TLE: SAT-A・SAT-B・SAT-C",
             affects="撮像の機会と衛星パスがずれる", hints="衛星カタログの TLE を更新する処理が動いているか"),
        Seen("forecast", "orbit", "雲量予報のファイル", OK, f"初期時刻 {clock(end - 7 * HOUR, now)}"),
    ]
    return out


def main() -> None:
    folder = sys.argv[1]
    end = int(sys.argv[2]) if len(sys.argv) > 2 else int(time.time() * 1000)
    os.makedirs(folder, exist_ok=True)
    kept = Store(folder, folder, PC)
    mute = {"id": "INC-20261227-140000-7c21", "from": end - 3 * DAY, "until": end - 3 * DAY + 20 * MINUTE, "by": "sato", "title": "サービスの再公開"}
    before = State()
    for now in range(end - 30 * HOUR, end + 1, 5 * MINUTE):
        items = {s.id: settle(before.items.get(s.id), s, now) for s in looked(now, end)}
        incidents = follow(before.incidents, items, now)
        if not before.items:
            incidents = work(work(incidents, mute, end - 3 * DAY), None, now)
        for i in incidents:
            if i["level"] == STOP:
                i["ticket"] = "TKT-000128" if "MIKAGE" in i["title"] else "TKT-000131"
                i["mail"] = {"stop": i["mail"]["stop"] or now, "back": i["mail"]["back"] or (now if i["to"] else None)}
        state = State(now, PC, items, incidents, {"minutes": 5, "mail": True})
        kept.add_line(state, changes(before.items, items))
        before = state
    kept.save(before)


if __name__ == "__main__":
    main()
