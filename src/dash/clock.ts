// 表示の部品「時計」（2026-12-22 tsudo「アナログ時計とデジタル時計のコンポーネントがほしい。タイムゾーンも設定できて、世界時計を
// 作れるような」）: 見え方（view.opts）の読み書き、時間帯の時刻、時差の言葉、都市の一覧と検索、パネルの大きさに合わせた並び。
// 時刻はこの PC の時計。時間帯の決まり（夏時間も）はブラウザの Intl が持つものを使う（通信なし・閉域でも動く）。
// 画面は views/Clock.tsx。DOM なし（単体テストが読む）。
import { foldText, narrowedAt } from "./trees";

export type ClockFace = "analog" | "digital";
export const CLOCK_FACES: [ClockFace, string][] = [["analog", "アナログ"], ["digital", "デジタル"]];
/** デジタルの並び（自動は、縦長で 3 つ以上なら一覧）。 */
export type ClockArrange = "" | "tile" | "list";
export const CLOCK_ARRANGES: [ClockArrange, string][] = [["", "自動"], ["tile", "並べる"], ["list", "一覧"]];

/** 時計 1 つ: 時間帯（IANA の名前・UTC・「+09:00」の形の決まった時差）と名前（"" は都市の名前）。 */
export interface ClockItem {
  zone: string;
  name: string;
}
/** 見え方（view.opts。既定と違うものだけを残す）。 */
export interface ClockOpts {
  face: ClockFace;
  clocks: ClockItem[];
  /** 秒を出す。 */
  sec: boolean;
  /** 日付を出す。 */
  date: boolean;
  /** 1 番目の時計との時差を出す。 */
  diff: boolean;
  /** 昼夜を色（アナログの文字盤）・印（デジタル）で。 */
  night: boolean;
  /** 12 時間表示（午前・午後）。 */
  h12: boolean;
  arrange: ClockArrange;
}
export const MAX_CLOCKS = 12;
const MAX_NAME = 40;
export const HOME_ZONE = "Asia/Tokyo";

const ZONE = /^(?:UTC|[+-]\d{2}:\d{2}|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/;
const oneOf = <T extends string>(v: unknown, list: [T, string][], d: T): T => (list.some(([k]) => k === v) ? (v as T) : d);

export function clockOpts(v: Record<string, unknown> | undefined): ClockOpts {
  const clocks: ClockItem[] = [];
  for (const x of Array.isArray(v?.clocks) ? v.clocks : []) {
    const o = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
    if (typeof o.zone !== "string" || !ZONE.test(o.zone)) continue;
    clocks.push({ zone: o.zone, name: typeof o.name === "string" ? o.name.trim().slice(0, MAX_NAME) : "" });
    if (clocks.length >= MAX_CLOCKS) break;
  }
  return {
    face: oneOf(v?.face, CLOCK_FACES, "analog"), clocks: clocks.length ? clocks : [{ zone: HOME_ZONE, name: "" }],
    sec: v?.sec !== false, date: v?.date !== false, diff: v?.diff !== false, night: v?.night !== false, h12: v?.h12 === true,
    arrange: oneOf(v?.arrange, CLOCK_ARRANGES, ""),
  };
}

/** 残す見え方（既定と違うものだけ）。 */
export function savedClockOpts(o: ClockOpts): Record<string, unknown> {
  const only = o.clocks.length === 1 && o.clocks[0].zone === HOME_ZONE && !o.clocks[0].name;
  return {
    ...(o.face !== "analog" ? { face: o.face } : {}),
    ...(only ? {} : { clocks: o.clocks.map((c) => ({ zone: c.zone, ...(c.name.trim() ? { name: c.name.trim().slice(0, MAX_NAME) } : {}) })) }),
    ...(o.sec ? {} : { sec: false }), ...(o.date ? {} : { date: false }), ...(o.diff ? {} : { diff: false }), ...(o.night ? {} : { night: false }),
    ...(o.h12 ? { h12: true } : {}), ...(o.arrange ? { arrange: o.arrange } : {}),
  };
}

// ---- 時間帯の時刻 ------------------------------------------------------------------------------------

/** ある時点の、その時間帯の時刻。 */
export interface Wall {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 曜日（0 は日曜）。 */
  week: number;
  /** UTC との差（分。夏時間も入れて）。 */
  offset: number;
}

/** 「+09:00」の形 → 分（ほかは null）。 */
function fixedOffset(zone: string): number | null {
  if (zone === "UTC") return 0;
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(zone);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null;
}

const formats = new Map<string, Intl.DateTimeFormat | null>();
function formatOf(zone: string): Intl.DateTimeFormat | null {
  let f = formats.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat("en-US", {
        timeZone: zone, calendar: "gregory", numberingSystem: "latn", hourCycle: "h23",
        year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
      });
    } catch {
      f = null; // このブラウザが知らない時間帯
    }
    formats.set(zone, f);
  }
  return f;
}

/** ある時点（ミリ秒）の、その時間帯の時刻（ブラウザが知らない時間帯は null）。 */
export function wallOf(zone: string, ms: number): Wall | null {
  const at = Math.floor(ms / 1000) * 1000;
  let offset = fixedOffset(zone);
  if (offset === null) {
    const f = formatOf(zone);
    if (!f) return null;
    const p: Record<string, number> = {};
    for (const x of f.formatToParts(at)) p[x.type] = Number(x.value);
    offset = Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at) / 60_000);
  }
  const d = new Date(at + offset * 60_000);
  return {
    year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(),
    week: d.getUTCDay(), offset,
  };
}

/** 夜（18 時〜6 時。その場所の時計の時刻で。日の出・日の入りではない）。 */
export const isNight = (w: Wall): boolean => w.hour < 6 || w.hour >= 18;

const p2 = (n: number) => String(n).padStart(2, "0");

/** 「午前」「午後」（24 時間表示なら ""）。 */
export const halfText = (w: Wall, h12: boolean): string => (h12 ? (w.hour < 12 ? "午前" : "午後") : "");
/** 「10:08」（12 時間表示は 0:08〜11:59、頭の 0 なし）。 */
export const minuteText = (w: Wall, h12: boolean): string => `${h12 ? w.hour % 12 : p2(w.hour)}:${p2(w.minute)}`;
export const secondText = (w: Wall): string => p2(w.second);
/** 「12/22（火）」。 */
export const dateText = (w: Wall): string => `${w.month}/${w.day}（${"日月火水木金土"[w.week]}）`;

/** 時間の長さ「9 時間」「5 時間 30 分」。 */
const spanText = (min: number): string => [Math.floor(min / 60) ? `${Math.floor(min / 60)} 時間` : "", min % 60 ? `${min % 60} 分` : ""].filter(Boolean).join(" ");

/** 基準の時計との差「−14 時間・前日」（同じなら「時差なし」）。 */
export function diffText(w: Wall, base: Wall): string {
  const min = w.offset - base.offset;
  const days = Math.sign(Date.UTC(w.year, w.month - 1, w.day) - Date.UTC(base.year, base.month - 1, base.day));
  if (!min) return "時差なし";
  return `${min < 0 ? "−" : "+"}${spanText(Math.abs(min))}${days ? (days < 0 ? "・前日" : "・翌日") : ""}`;
}

/** 「UTC+9」「UTC+5:30」「UTC−5」「UTC±0」。 */
export function offsetText(min: number): string {
  const a = Math.abs(min);
  return `UTC${min ? (min < 0 ? "−" : "+") : "±"}${Math.floor(a / 60)}${a % 60 ? `:${p2(a % 60)}` : ""}`;
}

// ---- 都市 --------------------------------------------------------------------------------------------

/** 都市: 時間帯・名前・国・ほかの言葉（検索だけ）。同じ時間帯のはじめの都市が、名前のない時計の名前になる。 */
type City = [zone: string, name: string, country: string, more?: string];
const REGIONS: [string, City[]][] = [
  ["基準", [["UTC", "UTC", "協定世界時", "GMT Z ズールー 世界標準時"]]],
  ["アジア", [
    ["Asia/Tokyo", "東京", "日本", "JST 日本時間 Tokyo Japan"], ["Asia/Seoul", "ソウル", "韓国", "KST Seoul"], ["Asia/Pyongyang", "平壌", "北朝鮮", "ピョンヤン Pyongyang"],
    ["Asia/Shanghai", "北京", "中国", "ペキン Beijing"], ["Asia/Shanghai", "上海", "中国", "シャンハイ Shanghai"], ["Asia/Hong_Kong", "香港", "中国", "ホンコン Hong Kong"],
    ["Asia/Urumqi", "ウルムチ", "中国", "Urumqi"], ["Asia/Taipei", "台北", "台湾", "タイペイ Taipei"], ["Asia/Ulaanbaatar", "ウランバートル", "モンゴル", "Ulaanbaatar"],
    ["Asia/Vladivostok", "ウラジオストク", "ロシア", "Vladivostok"], ["Asia/Sakhalin", "ユジノサハリンスク", "ロシア", "サハリン 樺太 Sakhalin"], ["Asia/Kamchatka", "ペトロパブロフスク・カムチャツキー", "ロシア", "カムチャツカ Kamchatka"],
    ["Asia/Yakutsk", "ヤクーツク", "ロシア", "Yakutsk"], ["Asia/Irkutsk", "イルクーツク", "ロシア", "Irkutsk"], ["Asia/Novosibirsk", "ノボシビルスク", "ロシア", "Novosibirsk"], ["Asia/Yekaterinburg", "エカテリンブルク", "ロシア", "Yekaterinburg"],
    ["Asia/Manila", "マニラ", "フィリピン", "Manila"], ["Asia/Ho_Chi_Minh", "ハノイ", "ベトナム", "Hanoi"], ["Asia/Ho_Chi_Minh", "ホーチミン", "ベトナム", "サイゴン Ho Chi Minh"],
    ["Asia/Phnom_Penh", "プノンペン", "カンボジア", "Phnom Penh"], ["Asia/Vientiane", "ビエンチャン", "ラオス", "Vientiane"], ["Asia/Bangkok", "バンコク", "タイ", "Bangkok"], ["Asia/Yangon", "ヤンゴン", "ミャンマー", "ネピドー Yangon"],
    ["Asia/Kuala_Lumpur", "クアラルンプール", "マレーシア", "Kuala Lumpur"], ["Asia/Singapore", "シンガポール", "シンガポール", "Singapore"], ["Asia/Brunei", "バンダルスリブガワン", "ブルネイ", "Brunei"],
    ["Asia/Jakarta", "ジャカルタ", "インドネシア", "Jakarta"], ["Asia/Makassar", "デンパサール", "インドネシア", "バリ マカッサル Bali"], ["Asia/Jayapura", "ジャヤプラ", "インドネシア", "パプア Jayapura"],
    ["Asia/Kolkata", "ニューデリー", "インド", "デリー IST Delhi"], ["Asia/Kolkata", "ムンバイ", "インド", "ボンベイ Mumbai"], ["Asia/Colombo", "コロンボ", "スリランカ", "Colombo"], ["Asia/Dhaka", "ダッカ", "バングラデシュ", "Dhaka"],
    ["Asia/Kathmandu", "カトマンズ", "ネパール", "Kathmandu"], ["Asia/Thimphu", "ティンプー", "ブータン", "Thimphu"], ["Indian/Maldives", "マレ", "モルディブ", "Male"], ["Asia/Karachi", "イスラマバード", "パキスタン", "Islamabad"], ["Asia/Karachi", "カラチ", "パキスタン", "Karachi"],
    ["Asia/Almaty", "アスタナ", "カザフスタン", "アルマトイ Astana"], ["Asia/Tashkent", "タシケント", "ウズベキスタン", "Tashkent"], ["Asia/Bishkek", "ビシュケク", "キルギス", "Bishkek"], ["Asia/Dushanbe", "ドゥシャンベ", "タジキスタン", "Dushanbe"], ["Asia/Ashgabat", "アシガバート", "トルクメニスタン", "Ashgabat"],
  ]],
  ["中東", [
    ["Asia/Kabul", "カブール", "アフガニスタン", "Kabul"], ["Asia/Tehran", "テヘラン", "イラン", "Tehran"], ["Asia/Dubai", "ドバイ", "アラブ首長国連邦", "UAE アブダビ Dubai"], ["Asia/Muscat", "マスカット", "オマーン", "Muscat"],
    ["Asia/Riyadh", "リヤド", "サウジアラビア", "Riyadh"], ["Asia/Qatar", "ドーハ", "カタール", "Doha"], ["Asia/Bahrain", "マナーマ", "バーレーン", "Manama Bahrain"], ["Asia/Kuwait", "クウェート", "クウェート", "Kuwait"],
    ["Asia/Baghdad", "バグダッド", "イラク", "Baghdad"], ["Asia/Aden", "サヌア", "イエメン", "アデン Sanaa Aden"], ["Asia/Damascus", "ダマスカス", "シリア", "Damascus"], ["Asia/Beirut", "ベイルート", "レバノン", "Beirut"],
    ["Asia/Amman", "アンマン", "ヨルダン", "Amman"], ["Asia/Jerusalem", "エルサレム", "イスラエル", "テルアビブ Jerusalem Tel Aviv"], ["Asia/Gaza", "ガザ", "パレスチナ", "Gaza"],
    ["Europe/Istanbul", "アンカラ", "トルコ", "Ankara"], ["Europe/Istanbul", "イスタンブール", "トルコ", "Istanbul"], ["Asia/Tbilisi", "トビリシ", "ジョージア", "Tbilisi"], ["Asia/Yerevan", "エレバン", "アルメニア", "Yerevan"], ["Asia/Baku", "バクー", "アゼルバイジャン", "Baku"],
  ]],
  ["ヨーロッパ", [
    ["Europe/London", "ロンドン", "イギリス", "英国 GMT BST London"], ["Europe/Dublin", "ダブリン", "アイルランド", "Dublin"], ["Europe/Lisbon", "リスボン", "ポルトガル", "Lisbon"], ["Atlantic/Reykjavik", "レイキャビク", "アイスランド", "Reykjavik"],
    ["Europe/Paris", "パリ", "フランス", "CET Paris"], ["Europe/Berlin", "ベルリン", "ドイツ", "CET Berlin"], ["Europe/Brussels", "ブリュッセル", "ベルギー", "EU NATO Brussels"], ["Europe/Amsterdam", "アムステルダム", "オランダ", "ハーグ Amsterdam"],
    ["Europe/Madrid", "マドリード", "スペイン", "Madrid"], ["Europe/Rome", "ローマ", "イタリア", "Rome"], ["Europe/Zurich", "ジュネーブ", "スイス", "チューリッヒ ベルン Geneva Zurich"], ["Europe/Vienna", "ウィーン", "オーストリア", "Vienna"],
    ["Europe/Prague", "プラハ", "チェコ", "Prague"], ["Europe/Warsaw", "ワルシャワ", "ポーランド", "Warsaw"], ["Europe/Budapest", "ブダペスト", "ハンガリー", "Budapest"], ["Europe/Belgrade", "ベオグラード", "セルビア", "Belgrade"],
    ["Europe/Copenhagen", "コペンハーゲン", "デンマーク", "Copenhagen"], ["Europe/Oslo", "オスロ", "ノルウェー", "Oslo"], ["Europe/Stockholm", "ストックホルム", "スウェーデン", "Stockholm"], ["Europe/Helsinki", "ヘルシンキ", "フィンランド", "Helsinki"],
    ["Europe/Tallinn", "タリン", "エストニア", "Tallinn"], ["Europe/Riga", "リガ", "ラトビア", "Riga"], ["Europe/Vilnius", "ビリニュス", "リトアニア", "Vilnius"],
    ["Europe/Kyiv", "キーウ", "ウクライナ", "キエフ Kyiv Kiev"], ["Europe/Chisinau", "キシナウ", "モルドバ", "Chisinau"], ["Europe/Bucharest", "ブカレスト", "ルーマニア", "Bucharest"], ["Europe/Sofia", "ソフィア", "ブルガリア", "Sofia"], ["Europe/Athens", "アテネ", "ギリシャ", "Athens"],
    ["Europe/Minsk", "ミンスク", "ベラルーシ", "Minsk"], ["Europe/Moscow", "モスクワ", "ロシア", "MSK Moscow"], ["Europe/Kaliningrad", "カリーニングラード", "ロシア", "Kaliningrad"], ["Europe/Samara", "サマーラ", "ロシア", "Samara"],
  ]],
  ["アフリカ", [
    ["Africa/Cairo", "カイロ", "エジプト", "Cairo"], ["Africa/Tripoli", "トリポリ", "リビア", "Tripoli"], ["Africa/Tunis", "チュニス", "チュニジア", "Tunis"], ["Africa/Algiers", "アルジェ", "アルジェリア", "Algiers"], ["Africa/Casablanca", "カサブランカ", "モロッコ", "ラバト Casablanca"],
    ["Africa/Khartoum", "ハルツーム", "スーダン", "Khartoum"], ["Africa/Addis_Ababa", "アディスアベバ", "エチオピア", "Addis Ababa"], ["Africa/Djibouti", "ジブチ", "ジブチ", "Djibouti"], ["Africa/Mogadishu", "モガディシュ", "ソマリア", "Mogadishu"], ["Africa/Nairobi", "ナイロビ", "ケニア", "Nairobi"],
    ["Africa/Lagos", "ラゴス", "ナイジェリア", "アブジャ Lagos"], ["Africa/Accra", "アクラ", "ガーナ", "Accra"], ["Africa/Dakar", "ダカール", "セネガル", "Dakar"], ["Africa/Kinshasa", "キンシャサ", "コンゴ民主共和国", "Kinshasa"],
    ["Africa/Luanda", "ルアンダ", "アンゴラ", "Luanda"], ["Africa/Maputo", "マプト", "モザンビーク", "Maputo"], ["Africa/Johannesburg", "ヨハネスブルグ", "南アフリカ", "プレトリア ケープタウン Johannesburg"], ["Indian/Antananarivo", "アンタナナリボ", "マダガスカル", "Antananarivo"],
  ]],
  ["北米", [
    ["America/New_York", "ニューヨーク", "アメリカ東部", "米国 EST EDT New York"], ["America/New_York", "ワシントン", "アメリカ東部", "米国 ワシントンDC EST EDT Washington"], ["America/Chicago", "シカゴ", "アメリカ中部", "米国 ヒューストン ダラス CST CDT Chicago"],
    ["America/Denver", "デンバー", "アメリカ山地", "米国 MST MDT コロラド Denver"], ["America/Phoenix", "フェニックス", "アメリカ・アリゾナ", "米国 Phoenix"], ["America/Los_Angeles", "ロサンゼルス", "アメリカ西部", "米国 サンフランシスコ シアトル サンディエゴ PST PDT Los Angeles"],
    ["America/Anchorage", "アンカレジ", "アメリカ・アラスカ", "米国 Anchorage"], ["Pacific/Honolulu", "ホノルル", "アメリカ・ハワイ", "米国 真珠湾 HST Honolulu Hawaii"],
    ["America/Toronto", "オタワ", "カナダ東部", "Ottawa"], ["America/Toronto", "トロント", "カナダ東部", "Toronto"], ["America/Vancouver", "バンクーバー", "カナダ西部", "Vancouver"], ["America/Halifax", "ハリファックス", "カナダ大西洋", "Halifax"],
  ]],
  ["中南米", [
    ["America/Mexico_City", "メキシコシティ", "メキシコ", "Mexico City"], ["America/Havana", "ハバナ", "キューバ", "Havana"], ["America/Panama", "パナマシティ", "パナマ", "Panama"], ["America/Bogota", "ボゴタ", "コロンビア", "Bogota"],
    ["America/Caracas", "カラカス", "ベネズエラ", "Caracas"], ["America/Lima", "リマ", "ペルー", "Lima"], ["America/La_Paz", "ラパス", "ボリビア", "La Paz"], ["America/Santiago", "サンティアゴ", "チリ", "Santiago"],
    ["America/Sao_Paulo", "ブラジリア", "ブラジル", "Brasilia"], ["America/Sao_Paulo", "サンパウロ", "ブラジル", "リオデジャネイロ Sao Paulo"], ["America/Argentina/Buenos_Aires", "ブエノスアイレス", "アルゼンチン", "Buenos Aires"], ["Atlantic/Stanley", "スタンリー", "フォークランド諸島", "Falkland"],
  ]],
  ["オセアニア・太平洋", [
    ["Australia/Sydney", "シドニー", "オーストラリア東部", "Sydney"], ["Australia/Sydney", "キャンベラ", "オーストラリア東部", "Canberra"], ["Australia/Brisbane", "ブリスベン", "オーストラリア", "Brisbane"], ["Australia/Adelaide", "アデレード", "オーストラリア", "Adelaide"],
    ["Australia/Darwin", "ダーウィン", "オーストラリア", "Darwin"], ["Australia/Perth", "パース", "オーストラリア西部", "Perth"], ["Pacific/Auckland", "ウェリントン", "ニュージーランド", "オークランド Wellington Auckland"],
    ["Pacific/Guam", "グアム", "アメリカ", "米国 Guam"], ["Pacific/Palau", "パラオ", "パラオ", "マルキョク Palau"], ["Pacific/Port_Moresby", "ポートモレスビー", "パプアニューギニア", "Port Moresby"], ["Pacific/Guadalcanal", "ホニアラ", "ソロモン諸島", "ガダルカナル Honiara"],
    ["Pacific/Majuro", "マジュロ", "マーシャル諸島", "クェゼリン Majuro"], ["Pacific/Fiji", "スバ", "フィジー", "Suva Fiji"], ["Pacific/Tahiti", "パペーテ", "フランス領ポリネシア", "タヒチ Tahiti"], ["Pacific/Midway", "ミッドウェー", "アメリカ", "Midway"],
    ["Indian/Chagos", "ディエゴガルシア", "イギリス領インド洋地域", "チャゴス Diego Garcia"],
  ]],
];

/** 「主な都市をまとめて足す」。 */
export const WORLD_CLOCKS: ClockItem[] = [
  { zone: "Asia/Tokyo", name: "" }, { zone: "UTC", name: "" }, { zone: "Asia/Shanghai", name: "" }, { zone: "Europe/Moscow", name: "" }, { zone: "Europe/London", name: "" }, { zone: "America/New_York", name: "ワシントン" },
];

/** 選べる時間帯 1 つ。 */
export interface ZoneChoice {
  zone: string;
  /** 時計の名前。 */
  name: string;
  /** 国・説明。 */
  place: string;
  /** 見出し（地域）。 */
  group: string;
  words: string[];
}

const CITY_CHOICES: ZoneChoice[] = REGIONS.flatMap(([group, list]) => list.map(([zone, name, place, more = ""]) => ({
  zone, name, place, group, words: [name, place, ...more.split(" "), more, zone].map(foldText).filter(Boolean),
})));

/** ブラウザの呼び方（別名 → 1 つの名前）。 */
const canonical = (zone: string): string => formatOf(zone)?.resolvedOptions().timeZone ?? zone;

let every: ZoneChoice[] | null = null;
/** 選べる時間帯のすべて（都市の一覧と、一覧にない IANA の時間帯）。 */
export function allZones(): ZoneChoice[] {
  if (every) return every;
  const cities = CITY_CHOICES.filter((c) => fixedOffset(c.zone) !== null || formatOf(c.zone));
  const known = new Set(cities.map((c) => canonical(c.zone)));
  const list = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const rest = list.filter((z) => z.includes("/") && !z.startsWith("Etc/") && !known.has(canonical(z))).map((zone): ZoneChoice => {
    const cut = zone.indexOf("/");
    const name = zone.slice(zone.lastIndexOf("/") + 1).replaceAll("_", " ");
    return { zone, name, place: zone.slice(0, cut), group: "ほかの時間帯", words: [name, zone].map(foldText) };
  });
  every = [...cities, ...rest];
  return every;
}

/** 打った時差「UTC+9」「+5:30」「-3」「GMT+0900」→ 分（時差でなければ null）。−12〜+14 時間。 */
export function typedOffset(typed: string): number | null {
  const m = /^(?:utc|gmt)?\s*([+\-−])\s*(\d{1,2})(?::?(\d{2}))?$/.exec(typed.normalize("NFKC").trim().toLowerCase());
  if (!m) return null;
  const min = Number(m[2]) * 60 + Number(m[3] ?? 0);
  const v = m[1] === "-" || m[1] === "−" ? -min : min;
  return Number(m[3] ?? 0) < 60 && v >= -720 && v <= 840 ? v || 0 : null;
}

const fixedZone = (min: number): string => (min ? `${min < 0 ? "-" : "+"}${p2(Math.floor(Math.abs(min) / 60))}:${p2(Math.abs(min) % 60)}` : "UTC");
const fixedChoice = (min: number): ZoneChoice => ({ zone: fixedZone(min), name: offsetText(min), place: "時差を固定・夏時間なし", group: "決まった時差", words: [] });

/** 打った言葉で探した時間帯。時差なら、決まった時差と、今その時差の都市。 */
export function searchZones(typed: string, now: number): ZoneChoice[] {
  const all = allZones();
  const off = typedOffset(typed);
  if (off !== null) return [...(off ? [fixedChoice(off)] : []), ...all.filter((c) => wallOf(c.zone, now)?.offset === off)];
  return narrowedAt(all.map((c) => c.words), typed).map((i) => all[i]);
}

/** 時間帯の選び（名前が都市の名前と同じならその都市。ニューヨークとワシントンなど同じ時間帯の都市のため）。 */
export function choiceOf(c: ClockItem): ZoneChoice {
  const off = fixedOffset(c.zone);
  if (off !== null && c.zone !== "UTC") return fixedChoice(off);
  const same = allZones().filter((x) => x.zone === c.zone);
  return same.find((x) => x.name === c.name) ?? same[0]
    ?? allZones().find((x) => canonical(x.zone) === canonical(c.zone))
    ?? { zone: c.zone, name: c.zone.slice(c.zone.lastIndexOf("/") + 1).replaceAll("_", " "), place: c.zone, group: "", words: [] };
}

/** 時計の名前（決めていなければ都市の名前）。 */
export const clockName = (c: ClockItem): string => c.name || choiceOf(c).name;

/** 時間帯を選び直した時計（自分で付けた名前は残し、都市の名前のままなら選んだ都市の名前に）。 */
export function chosen(c: ClockItem, to: ZoneChoice): ClockItem {
  const own = c.name && c.name !== choiceOf(c).name;
  if (own) return { zone: to.zone, name: c.name };
  // その時間帯のはじめの都市なら、名前は空のまま（時間帯だけで決まる）
  return { zone: to.zone, name: choiceOf({ zone: to.zone, name: "" }).name === to.name ? "" : to.name };
}

// ---- 並び（パネルの大きさに合わせる）------------------------------------------------------------------

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** 文字の幅の見当（文字の大きさを 1 として）。 */
export const textEm = (s: string): number => [...s].reduce((w, c) => w + (/[\u0000-\u00ff−]/.test(c) ? 0.6 : 1), 0);
const GAP = 12;
/** 文字の行の高さ（文字の大きさを 1 として。画面の lineHeight も同じ）。 */
export const LINE = 1.35;

/** 下に出す言葉の幅（文字の大きさを 1 として）: 日付・時差（出さないものは 0）。 */
export interface SubWidth {
  date: number;
  diff: number;
}
/** 日付と時差が 1 行に入るか（入らなければ 2 行）。 */
const subLines = (s: SubWidth, size: number, room: number): number => (s.date && s.diff ? ((s.date + s.diff + 1) * size <= room ? 1 : 2) : s.date || s.diff ? 1 : 0);

export interface FaceFit {
  cols: number;
  /** 文字盤の直径・名前と時刻の文字・日付と時差の文字（px）。 */
  face: number;
  font: number;
  sub: number;
  /** 名前と時刻を 2 行に（幅に入らないとき）。 */
  stack: boolean;
  /** 日付と時差を出す（小さなパネルで入らないときは省く）。 */
  subs: boolean;
}
/** 最小の文字盤（これより小さくなるときは、パネルの中でスクロール）。 */
export const MIN_FACE = 48;

type FaceText = SubWidth & { name: number; time: number };

/** 高さ room・幅 wide のますに入る文字盤（ok: 文字も入る）。 */
function faceIn(wide: number, room: number, s: FaceText): Omit<FaceFit, "cols" | "subs"> & { ok: boolean } {
  const at = (f: number) => {
    const font = Math.round(clamp(f * 0.1, 12, 28));
    const sub = Math.max(11, Math.round(font * 0.82));
    const stack = (s.name + 0.4 + s.time) * font > wide;
    const ok = f + 6 + LINE * (font * (stack ? 2 : 1) + sub * subLines(s, sub, wide)) <= room && Math.max(s.date, s.diff) * sub <= wide && f <= wide;
    return { face: f, font, sub, stack, ok };
  };
  let f = Math.floor(Math.max(MIN_FACE, Math.min(wide, room)));
  while (f > MIN_FACE && !at(f).ok) f--;
  return at(f);
}

/** アナログ: 文字盤がいちばん大きくなる列の数（ほぼ同じなら、空きのますが少ないほう）。name・time は名前（いちばん長いもの）と時刻の幅。 */
export function fitFaces(n: number, w: number, h: number, sub: SubWidth, name: number, h12 = false): FaceFit {
  const solve = (s: FaceText): (FaceFit & { ok: boolean }) => {
    let best: (FaceFit & { ok: boolean }) | null = null;
    let empty = 0;
    for (let cols = 1; cols <= n; cols++) {
      const rows = Math.ceil(n / cols);
      const wide = (w - GAP * (cols - 1)) / cols;
      // 最小の文字盤も入らない列の数は使わない
      if (cols > 1 && wide < MIN_FACE) break;
      const it = faceIn(wide, (h - GAP * (rows - 1)) / rows, s);
      const spare = cols * rows - n;
      const better = !best || (it.ok !== best.ok ? it.ok : it.face > best.face * 1.04 || (it.face >= best.face * 0.96 && spare < empty) || (it.face === best.face && spare === empty));
      if (!better) continue;
      best = { cols, ...it, subs: Boolean(s.date || s.diff) };
      empty = spare;
    }
    return best!;
  };
  const text = { name, time: 2.95 + (h12 ? 2.4 : 0) };
  const full = solve({ ...text, ...sub });
  const { ok: _ok, ...fit } = full.ok ? full : solve({ ...text, date: 0, diff: 0 });
  return fit;
}

export interface DigitFit {
  list: boolean;
  cols: number;
  /** 時刻・名前・日付と時差の文字（px）。 */
  time: number;
  font: number;
  sub: number;
  /** 一覧で、日付と時差を名前の下に。 */
  under: boolean;
}

/** 時刻の幅（時刻の文字の大きさを 1 として。秒は半分、午前・午後は 0.4 の大きさ）。 */
export const timeEm = (o: Pick<ClockOpts, "sec" | "h12">): number => 2.95 + (o.sec ? 0.8 : 0) + (o.h12 ? 0.95 : 0);
const MIN_TIME = 18;

function tileFit(n: number, w: number, h: number, s: SubWidth, em: number): DigitFit {
  let best: DigitFit | null = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    const wide = (w - GAP * (cols - 1)) / cols;
    const room = (h - GAP * (rows - 1)) / rows;
    if (cols > 1 && wide < MIN_TIME * em) break;
    const fonts = (t: number) => ({ font: Math.round(clamp(t * 0.26, 12, 40)), sub: Math.round(clamp(t * 0.2, 11, 30)) });
    let t = Math.floor(clamp(Math.min(wide / em, room), MIN_TIME, 240));
    for (; t > MIN_TIME; t--) {
      const { font, sub } = fonts(t);
      if (t * 1.1 + LINE * (font + sub * subLines(s, sub, wide)) <= room) break;
    }
    if (!best || t >= best.time) best = { list: false, cols, time: t, ...fonts(t), under: false };
  }
  return best!;
}

function listFit(n: number, w: number, h: number, s: SubWidth, em: number, name: number): DigitFit & { ok: boolean } {
  const row = h / n;
  const fonts = (t: number) => ({ font: Math.round(clamp(t * 0.55, 12, 24)), sub: Math.round(clamp(t * 0.45, 11, 18)) });
  const width = (t: number, under: boolean) => {
    const { font, sub } = fonts(t);
    // 名前の横の昼夜の印（1.4 文字）と、日付と時差の間のすき間も
    const left = under ? Math.max((name + 1.4) * font, (s.date + s.diff + 1) * sub) : (name + 1.4) * font + (s.date || s.diff ? 16 + (s.date + s.diff + 1) * sub : 0);
    return left + 16 + em * t;
  };
  const tall = (t: number, under: boolean) => {
    const { font, sub } = fonts(t);
    return Math.max(t * 1.1, under ? LINE * (font + sub) : LINE * font) + 9;
  };
  const top = Math.floor(clamp(row - 9, MIN_TIME, 64));
  const solve = (under: boolean): number => {
    for (let t = top; t >= MIN_TIME; t--) if (width(t, under) <= w && tall(t, under) <= row) return t;
    return 0;
  };
  const one = solve(false);
  const two = s.date || s.diff ? solve(true) : 0;
  const under = two > one * 1.15;
  const time = under ? two : one;
  return { list: true, cols: 1, time: time || MIN_TIME, ...fonts(time || MIN_TIME), under: time ? under : Boolean(s.date || s.diff), ok: time > 0 };
}

/** デジタル: 並べるか一覧か（自動は、広くない縦長のパネルに 3 つ以上なら一覧）と、文字の大きさ。name はいちばん長い名前の幅。 */
export function fitDigits(n: number, w: number, h: number, s: SubWidth, o: Pick<ClockOpts, "sec" | "h12" | "arrange">, name: number): DigitFit {
  const em = timeEm(o);
  if (o.arrange === "tile") return tileFit(n, w, h, s, em);
  const { ok, ...list } = listFit(n, w, h, s, em, name);
  if (o.arrange === "list" || (n >= 3 && w < 640 && w < h * 2 && ok)) return list;
  return tileFit(n, w, h, s, em);
}

/** 針の角度（度）: 時・分・秒。 */
export const handAngles = (w: Wall): { hour: number; minute: number; second: number } => ({
  hour: (w.hour % 12) * 30 + w.minute / 2, minute: w.minute * 6 + w.second / 10, second: w.second * 6,
});
