// 公開した Web ツールを外から呼ぶ（タスク スケジューラなど）: 呼び出し用の PowerShell と curl の例。
// PowerShell は Windows PowerShell 5.1 でも動く書き方（UTF-8 の BOM つきで保存。BOM がないと日本語が化ける）。
import { paramKey, resultOutputs, type Pipeline } from "./model";

export interface CallSpec {
  /** Web ツールの URL（…/GPServer）。 */
  tool: string;
  /** トークンを取るポータル（"" はトークンなし）。 */
  portal: string;
  /** 統合 Windows 認証でトークンを取るか（false: -Token で渡す）。 */
  windows: boolean;
  sync: boolean;
  /** Web ツールの名前（ファイル名）。 */
  name: string;
}

/** スクリプト自身の引数（実行時の値の名前と重なったら、値のほうに Value_ を付ける）。 */
const OWN = ["Token", "Log", "TimeoutMinutes"];

/** PowerShell の引数の名前と Web ツールの入力の名前。 */
export function scriptParams(p: Pipeline): { ps: string; key: string; type: string; def: string; choices: string[]; label: string }[] {
  return p.params.map((x, k) => {
    const key = paramKey(p, k);
    const ps = OWN.some((o) => o.toLowerCase() === key.toLowerCase()) ? `Value_${key}` : key;
    const def = x.default === undefined || x.default === null ? "" : String(x.default);
    return { ps, key, type: x.type, def, choices: x.type === "choice" ? (x.choices ?? []).map(String) : [], label: x.label || x.name };
  });
}

/** タスク スケジューラに登録するコマンド（既定の値を入れた例）。 */
export function commandLine(p: Pipeline, name: string): string {
  const usage = scriptParams(p).map((x) => ` -${x.ps} ${x.def ? (/\s/.test(x.def) ? `"${x.def}"` : x.def) : "<値>"}`).join("");
  return `powershell -NoProfile -ExecutionPolicy Bypass -File run_etl_${name}.ps1${usage} -Log C:\\etl\\logs\\${name}.log`;
}

/** PowerShell の文字列（単引用符）。 */
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** 呼び出し用の PowerShell（run_etl_<名前>.ps1）。 */
export function powershell(p: Pipeline, c: CallSpec): string {
  const params = scriptParams(p);
  const outputs = resultOutputs(p);
  const lines: string[] = [];
  lines.push(
    "<#",
    `  MIKAGE 空間 ETL「${p.name}」の Web ツールの呼び出し（タスク スケジューラ用）。MIKAGE の統合データ分析「空間 ETL」が作成。`,
    `  Web ツール: ${c.tool}/Run`,
    "",
    "  使い方:",
    `    ${commandLine(p, c.name)}`,
    "  実行時の値（省略した値は組み立ての既定。日時の空は「実行した時刻」）:",
    ...(params.length ? params.map((x) => `    -${x.ps}: ${x.label}（${{ date: "日時。例 2026-12-20 09:00", number: "数", text: "文字", choice: `選択肢 ${x.choices.join("・")}` }[x.type] ?? x.type}）`) : ["    なし"]),
    c.portal
      ? c.windows
        ? "  トークン: ポータルの統合 Windows 認証で、このスクリプトを実行する Windows の利用者（タスクの「実行するユーザー」）として取得。"
        : "  トークン: -Token で渡す（ポータルで発行したもの）。"
      : "  トークン: なし（サインインのないサーバー）。",
    "  終了コード: 0 成功、1 失敗（理由はログと標準出力）。",
    "#>",
    "param(",
  );
  const decl = params.map((x) => {
    const valid = x.choices.length ? `[ValidateSet(${["", ...x.choices].map(q).join(", ")})]` : "";
    return `  ${valid}[string]$${x.ps} = ${q(x.def)},`;
  });
  lines.push(...decl, "  [string]$Token = '',", "  [string]$Log = '',", "  [int]$TimeoutMinutes = 60", ")");
  lines.push(
    "$ErrorActionPreference = 'Stop'",
    "[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12",
    `$Tool = ${q(c.tool + "/Run")}`,
    `$Portal = ${q(c.portal)}`,
    `$UseWindows = $${c.windows ? "true" : "false"}`,
    `$Sync = $${c.sync ? "true" : "false"}`,
    "# トークンを結び付ける名前（要求の Referer と同じもの）",
    "$Referer = $Tool",
    "$Headers = @{ Referer = $Referer }",
    "",
    "function Write-Log([string]$Message) {",
    "  $line = '{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $Message",
    "  Write-Output $line",
    "  if ($Log) { Add-Content -Path $Log -Value $line -Encoding UTF8 }",
    "}",
    "",
    "function Invoke-Esri([string]$Url, [hashtable]$Form) {",
    "  $Form['f'] = 'json'",
    "  if ($script:Tok) { $Form['token'] = $script:Tok }",
    "  $r = Invoke-RestMethod -Uri $Url -Method Post -Body $Form -Headers $Headers -UseDefaultCredentials",
    "  if ($r.error) { throw ('{0}（{1}）' -f $r.error.message, (($r.error.details) -join ' / ')) }",
    "  return $r",
    "}",
    "",
    "# 日時（例 2026-12-20 09:00）→ Web ツールに渡すミリ秒",
    "function ConvertTo-EpochMs([string]$Text) {",
    "  return [string]([DateTimeOffset](Get-Date $Text)).ToUnixTimeMilliseconds()",
    "}",
    "",
    "try {",
    "  $script:Tok = $Token",
    "  if (-not $script:Tok -and $Portal -and $UseWindows) {",
    "    $t = Invoke-RestMethod -Uri \"$Portal/sharing/rest/generateToken\" -Method Post -UseDefaultCredentials -Body @{",
    "      request = 'getToken'; client = 'referer'; referer = $Referer; expiration = [string]($TimeoutMinutes + 10); f = 'json' }",
    "    if ($t.error -or -not $t.token) { throw ('トークンの取得に失敗: {0}' -f $t.error.message) }",
    "    $script:Tok = $t.token",
    "  }",
    "  $form = @{}",
  );
  for (const x of params) {
    const value = x.type === "date" ? `ConvertTo-EpochMs $${x.ps}` : `$${x.ps}`;
    lines.push(`  if ($${x.ps} -ne '') { $form[${q(x.key)}] = ${value} }`);
  }
  lines.push(
    "  Write-Log ('開始: ' + $Tool)",
    "  if ($Sync) {",
    "    $r = Invoke-Esri \"$Tool/execute\" $form",
    "    $report = ($r.results | Where-Object { $_.paramName -eq 'report' } | Select-Object -First 1).value",
    "    foreach ($m in $r.messages) { Write-Log ('  ' + $m.description) }",
    ...outputs.flatMap((o) => [`    $${o.key} = ($r.results | Where-Object { $_.paramName -eq ${q(o.key)} } | Select-Object -First 1).value.url`, `    if ($${o.key}) { Write-Log (${q(`${o.label}: `)} + $${o.key}) }`]),
    "  } else {",
    "    $job = (Invoke-Esri \"$Tool/submitJob\" $form).jobId",
    "    Write-Log ('ジョブ: ' + $job)",
    "    $end = (Get-Date).AddMinutes($TimeoutMinutes)",
    "    do {",
    "      Start-Sleep -Seconds 5",
    "      $s = Invoke-Esri \"$Tool/jobs/$job\" @{ returnMessages = 'true' }",
    "      if ((Get-Date) -gt $end) { throw ('{0} 分以内に未完了（ジョブ {1}）' -f $TimeoutMinutes, $job) }",
    "    } while ($s.jobStatus -in @('esriJobNew', 'esriJobSubmitted', 'esriJobWaiting', 'esriJobExecuting', 'esriJobCancelling'))",
    "    foreach ($m in $s.messages) { Write-Log ('  ' + $m.description) }",
    "    if ($s.jobStatus -ne 'esriJobSucceeded') { throw ('Web ツールが失敗（' + $s.jobStatus + '）') }",
    "    $report = (Invoke-Esri \"$Tool/jobs/$job/results/report\" @{}).value",
    ...outputs.flatMap((o) => [`    $${o.key} = (Invoke-Esri "$Tool/jobs/$job/results/${o.key}" @{}).value.url`, `    if ($${o.key}) { Write-Log (${q(`${o.label}: `)} + $${o.key}) }`]),
    "  }",
    "  $rep = $report | ConvertFrom-Json",
    "  foreach ($m in $rep.messages) { Write-Log ('  ' + $m) }",
    "  if (-not $rep.ok) { throw ('失敗: ' + $rep.failed) }",
    "  Write-Log ('成功（{0} 秒）' -f $rep.seconds)",
    "  exit 0",
    "} catch {",
    "  Write-Log ('失敗: ' + $_)",
    "  exit 1",
    "}",
  );
  return lines.join("\r\n") + "\r\n";
}

/** curl の例（1 行。トークンは <トークン>）。 */
export function curlExample(p: Pipeline, c: CallSpec): string {
  const params = scriptParams(p);
  const form = params.filter((x) => x.def !== "").map((x) => ` -d ${JSON.stringify(`${x.key}=${x.type === "date" ? "<ミリ秒>" : x.def}`)}`).join("");
  return `curl -s -X POST "${c.tool}/Run/${c.sync ? "execute" : "submitJob"}" -d f=json${c.portal ? " -d token=<トークン>" : ""}${form}`;
}
