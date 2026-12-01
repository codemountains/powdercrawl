# 開発と公開判定

## ローカルで起動する

Node.js 24 と npm を使う。初回は以下の順で実行する。

```sh
npm ci
npm run db:local
npm run dev
```

`db:local` と `dev` はステージングの設定を使い、`--local` でローカルのD1とR2を利用する。

`http://localhost:8787` で日本語のトップページ、`/en` で英語版、`/mcp` で読み取り専用の MCP サーバーに接続できる。マイグレーションは気象庁の積雪観測所マスターも登録する。直前の正時のアメダス1時間降雪量と毎時CSVをローカルに取り込むには、Wrangler のスケジュールテスト用URLを使う。

```sh
node --input-type=module <<'JS'
const hour = (Math.floor(Date.now() / 3_600_000) - 1) * 3_600_000;
for (const [cron, minute] of [["7,20,27,30,40,47,50,54 * * * *", 54], ["0,5,10,55 * * * *", 55]]) {
  const query = new URLSearchParams({ cron, time: String(hour + minute * 60_000) });
  const response = await fetch("http://localhost:8787/cdn-cgi/local/scheduled?" + query);
  console.log(response.status, await response.text());
  if (!response.ok) process.exitCode = 1;
}
JS
```

`npm run check` で型チェック、`npm test` で収集・照会・配信のテストを行う。`npm run build` はステージング設定で Wrangler の dry-run を実行し、`npm run test:e2e` はその出力を隔離したローカル Worker で起動する。E2E では実CSVから抽出したフィクスチャを現在の時刻に合わせ、Cron、D1、R2、日英の Web ページと MCP クライアントを通して同じ数値を照合する。開発用 DB に試験値を書き込むことはない。

`npm run test:browser` は検索索引を生成し、インストール済みの Google Chrome で日英の観測所候補、キーボード操作、候補を読み込めない場合の一覧検索、会話の読み上げ対象、初回表示時のレイアウトを確認する。

## 収集と復旧

- 通常取得は毎時55分。8種類の時刻指定CSVが検証できた時点で、観測値とRawの参照をD1へ一括公開する。気象庁の出典URLは観測時刻から再構成する。
- 1時間降雪量は毎時54分に、気象庁アメダスの当日・当該正時の全国データから取得する。翌時の07分に再取得し、27分・47分は直近24時間の欠落を補う。補完対象がない47分には23時間前の訂正を確認する。各時刻の観測値・品質と出典をD1に保存して14日間保持する。取得失敗と訂正は毎時CSVとは独立して扱う。
- 再試行は次の時の00・05・10分。途中まで保存できたRawは再利用する。20・30・40・50分の各起動で直近24時間の欠落を古い順に1時間ずつ処理する。空き枠の20分と50分には取得済みデータの訂正を確認する。
- シーズン累積降雪量はJST 05:15に前日分を取得する。日別履歴はJST 06:15に前日分、以降1時間ごとに1日ずつ遡り、12:15に7日前分を確認する。各枠の25・35・45分は未完了分の再試行に使う。日別値は30日保持し、累積値は最新の集計日を保持する。移行時は、保存済みの毎時CSVに由来するJST 24時の2指標を日別履歴へ引き継ぐ。
- 日別CSVをR2に保存した後で公開が中断した場合、同じ枠の再試行で保存済みの原本を読み直す。累積値の当日訂正を確認するには、対象の05:15の起動を再実行する。気象庁側で取得期限があるため、観測値を引用するときは対象日とPowdercrawlの観測所ページのURLを添える。
- JST 03:17 に14日の毎時値と7日の取得失敗記録を整理し、上流の取得期限を越えた欠落を記録する。
- 観測所マスターの自動更新は一時停止中。初回はD1マイグレーションに含まれるマスターを使う。再開するには `wrangler.jsonc` の `triggers.crons` に `32 18 * * SUN`（月曜03:32 JST）を追加し、再デプロイする。その際は更新されたマスターを[観測所候補の索引](implementation.md#技術スタック)にも反映する。現在はマイグレーションからビルド時に生成している。
- 月間のR2使用量が予算に近づいたら検証用の再生を終了する。通常収集だけで超過を見込む場合、`RAW_WRITES_ENABLED` を文字列 `false` に設定する。R2の読み書きを停止し、対象時刻の失敗をD1に記録する。再開後は24時間以内の欠落を欠落補完処理が拾う。

## GitHub Actionsで過去のCSVを取得する

**Actions → Backfill JMA CSV → Run workflow** でブランチ `main` を選ぶ。`environment` は取得先の `staging`（既定）または `production`、`dataset` は `hourly`・`daily`・`season` から選ぶ。GitHub Actionsのランナーが、選択した環境のD1とR2にリモートバインディングで接続し、観測値とCSV原本を保存する。実行には対象環境のマイグレーション適用済みD1、R2、および環境別のCloudflare認証情報を使う。[環境とSecretsの設定](#github-actionsからデプロイする)

`start` と `end` は日本時間で両方を指定する。毎時は `YYYY-MM-DDTHH:00`（例 `2026-12-01T05:00`）、日別・シーズン累積は `YYYY-MM-DD`。1時点だけなら両方に同じ値を指定する。毎時CSVは通常、対象正時の50分過ぎに更新される。[対象期間と取得項目](data-collection.md#全国一括csvの手動取得)

たとえば日別値をステージングへ取り込むには、次の日付を取得したいJST日付に置き換えて実行する。

```sh
day=2026-11-30
gh workflow run backfill.yml --ref main -f environment=staging \
  -f dataset=daily -f start="$day" -f end="$day"
```

実行の **Summary** に、指定した各時点の取得件数、季節休止、保存済みによるスキップ、失敗理由が表示される。1時点でも取得に失敗するとジョブは失敗となり、成功分は履歴に残る。同じ期間で再実行すると保存済みの時点を飛ばして欠落を補う。

## GitHub Actionsからデプロイする

Wrangler の既定のデプロイ先はステージング。本番を選ぶと、ワークフローは `CLOUDFLARE_ENV=production` を設定する。両環境は同じコードと収集スケジュールを使う。

| 環境 | Worker・D1 データベースの名前 | R2 バケット | レート制限の名前空間ID |
| --- | --- | --- | --- |
| `staging` | `powdercrawl-staging` | `powdercrawl-staging-raw` | `843072` |
| `production` | `powdercrawl-production` | `powdercrawl-production-raw` | `843071` |

観測所マスターの自動更新を停止している間は、各環境が4件のCronトリガーを使う。Workers Free の上限はアカウントあたり5件。同じアカウントで両環境を稼働させるには計8枠が必要。[Cloudflare Workers のアカウント上限](https://developers.cloudflare.com/workers/platform/limits/#account-plan-limits)

初回は対象のCloudflareアカウントで `workers.dev` サブドメインを登録し、表の名前でD1と非公開のR2 Standardバケットを用意する。各バケットの `raw/` 配下には14日で削除するルールを設定する。次はステージングの例。本番では本番アカウントの認証情報とバケット名 `powdercrawl-production-raw` を使う。

```sh
npx wrangler r2 bucket lifecycle add powdercrawl-staging-raw expire-raw raw/ --expire-days 14
npx wrangler r2 bucket lifecycle list powdercrawl-staging-raw
```

過剰照会対策の初期設定は1接続元につき1分120回。Cloudflareの拠点ごとの概算制限で、HTTPリクエストの受付時に超過していれば HTTP 429 と `Retry-After` を返す。バッチ内の照会の数え方と応答は[MCPの共通仕様](mcp.md#共通仕様)を参照。初回は表の名前空間IDが対象アカウントの他の用途で使われていないことを確認する。

GitHubの **Settings → Environments** で `staging` と `production` を用意し、それぞれデプロイを許可するブランチに `main` を指定する。各環境の **Environment secrets** に次の値を登録する。

| Secret | 設定する値 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | D1とR2を用意したCloudflareアカウントのID |
| `CLOUDFLARE_API_TOKEN` | 同じアカウントでWorkerのデプロイ、D1の更新、R2バケットの参照ができるAPIトークン。初回はWorkerの作成権限も必要。[Cloudflareの設定手順](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/) |
| `CLOUDFLARE_CUSTOM_DOMAIN`（任意） | その環境専用のホスト名のみ。スキーム、パス、ワイルドカードは省く。 |
| `OPENAI_APPS_CHALLENGE`（任意） | ChatGPTのドメイン所有確認用に、その環境の公開ホストで配信するトークン。[設定手順](#chatgptのドメイン確認トークンを設定する) |

独自ドメインを使う場合は、対象アカウントの有効なCloudflareゾーンに属するホスト名を用意し、APIトークンに対象ゾーンの **Zone → Workers Routes → Write** 権限を付与する。ワークフローは選択した環境のsecretを `wrangler deploy --domain` に渡す。初回デプロイで未設定の場合は `workers.dev` で公開する。[Cloudflareのドメイン設定権限](https://developers.cloudflare.com/workers/authorization/workers/#routes-and-custom-domains)

登録済みの独自ドメインを解除するには、対象環境のsecretを削除し、Cloudflareダッシュボードで対象Workerの **Settings → Domains & Routes** からそのドメインを削除する。

デプロイ指示を受けたら、マージ後にGitHubの **Actions → Deploy → Run workflow** でブランチ `main` と対象の `environment` を選ぶ。既定の環境は `staging`。CLIでは対象に応じて次のコマンドのいずれかを実行する。

- ステージングにデプロイするには `gh workflow run deploy.yml --ref main -f environment=staging` を使う。
- 本番にデプロイするには `gh workflow run deploy.yml --ref main -f environment=production` を使う。

CIは選択時点のコミットで型チェック、テスト、両環境のWrangler dry-run、ローカルE2Eを実行する。すべて成功したら、選択した環境のD1に未適用のマイグレーションを順に適用し、同じ環境のWorkerとCronトリガーをデプロイする。実行結果は `deploy` ジョブのログ、公開先は対象Workerの **Settings → Domains & Routes** で確認できる。

### ステージングURLを手元で設定する

ステージングのWorkerの **Settings → Domains & Routes** でホスト名を確認する。手元のシェルで次の `<ホスト名>` をその値に置き換えて実行する。`POWDERCRAWL_URL` には `https://` とホスト名までを指定する。

```sh
export POWDERCRAWL_URL='https://<ホスト名>'
```

### ChatGPTのドメイン確認トークンを設定する

1. GitHubの **Settings → Environments → staging → Environment secrets** に `OPENAI_APPS_CHALLENGE` を登録する。ステージングでの疎通確認には任意のダミー値を使える。本番は **production** に、OpenAIの申請ポータルが発行した値を空白や改行を入れずに登録する。この値はデプロイ後に公開URLから読める。
2. **Actions → Deploy → Run workflow** で `main` と設定先の環境を選ぶ。ビルド時にその環境のSecretを読み込むため、値の更新時も再デプロイする。Secretを削除して再デプロイすると、確認用URLは404に戻る。
3. ステージングでは[上の手順](#ステージングurlを手元で設定する)で `POWDERCRAWL_URL` を設定し、`curl -fsS "$POWDERCRAWL_URL/.well-known/openai-apps-challenge"` で応答本文が設定値と一致することを確かめる。本番では [powdercrawl.comの確認用URL](https://powdercrawl.com/.well-known/openai-apps-challenge) を開き、発行された値と一致したらポータルで **Verify Domain** を実行する。[OpenAIのドメイン確認手順](https://developers.openai.com/plugins/deploy/submission#domain-verification-details)

## Cloudflareでの検証

### 実測する項目

1. FreeアカウントのWorkers・D1・R2の既存利用量を控え、検証環境で72時間連続収集する。3時点の欠落を24時間以内に復元し、Raw保存後の再開と無変更再実行を確認する。
2. Workers Observability の実行ごとの CPU 時間・経過時間・成否・サブリクエスト数を、Cron式とHTTP経路ごとに集計する。収集ログの観測時刻、ファイル数、地点数、D1課金行数、R2操作数とバイト数を照合する。MCPでは初期化とツール一覧もHTTPリクエストに含める。
3. 最新・検索・履歴・ランキングをHTML、Markdown、MCPから取得する。HTML/Markdownは各言語のキャッシュ命中・未命中を分け、毎時履歴336時間、日別履歴30日、ランキング100件を含める。D1の `meta.rows_read`・`rows_written` の合計をダッシュボードと比較する。
4. 毎時値の保持が定常状態になる15日目と、日別値がそろう31日目に、期限削除前後のD1容量・追加/削除課金行数とR2の保存量を記録する。全照会がキャッシュ未命中の場合も含め、通常日・復旧日それぞれでランキング2,000件、他3経路各1,000件の日次負荷を試算する。各枠の残量を1件あたりの消費量で割り、最初に上限に達する件数を算出する。
5. 実測日、サンプル数、中央値・p95・最大値、失敗数、他用途の使用量、30日換算の前提と結果を記録する。実行種別ごとのCPU p95が8 ms以下、CPU上限による失敗が0件、各枠の使用率が80%以下であることを確認して公開を判断する。詳細は[MVP実装計画の公開判定](implementation-plan.md#cloudflare無料枠での公開判定)を参照。

### 照会とWorker実行を照合する

次のコマンドはステージングへのデプロイ後に実行する。`POWDERCRAWL_URL` にステージングのオリジン、`POWDERCRAWL_WORKER` に `powdercrawl-staging` を設定する。ログの取得にはステージングの `CLOUDFLARE_ACCOUNT_ID` と、対象アカウントの `Workers Observability Write` または `Observability Write` 権限を持つ `CLOUDFLARE_API_TOKEN` が必要。`FROM` と `TO` は照会とCronを含むISO 8601の日時（タイムゾーン付き）とする。[Workers LogsのQuery API](https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/telemetry/methods/query/)

```sh
mkdir -p .tmp/release
node scripts/release/probe.mjs "$POWDERCRAWL_URL" > .tmp/release/probes.jsonl
node scripts/release/traces.mjs "$POWDERCRAWL_WORKER" "$FROM" "$TO" > .tmp/release/traces.jsonl
node scripts/release/report.mjs .tmp/release/traces.jsonl .tmp/release/probes.jsonl > .tmp/release/report.json
```

1. プローブは長野の観測所検索、白馬の最新値・336時間の毎時履歴・30日の日別履歴、全国ランキング100件を照会する。近傍検索、白馬と関山の3時間降雪量の比較、白馬の336時間の積雪深統計、長野県で直近3時間に1 cm以上降った地点の検索も計測する。Webでは日英それぞれHTML・Markdownで同じURLを2回ずつ読む。MCPでは接続とツール一覧を取得し、8ツールを呼ぶ。各HTTPの結果を1行ずつ記録し、失敗時には終了コード1を返す。
2. レポートはCloudflareのRay IDで照合する。`groups` の `cpuMs` はWorkerのCPU、`wallMs` はWorkerの経過時間、`probeElapsedMs` はクライアントが応答ヘッダーを受け取るまでの時間（すべてms）。キャッシュは応答の `hit`・`miss`・`bypass` を使う。検索条件付きURLは `bypass`。履歴などで `miss` が採れなかった場合は、次の観測値公開後に再測定する。
3. `coverage` で失敗・未照合・CPU欠測を確認する。各グループの `usageSamples` は必要な課金カウンタを取得できた実行数。CronでD1が使用量を返す前に失敗した場合は、それまでに取得した分を集計し、`coverage.incompleteUsage` に1件加える。`usageSamples` が `samples` に満たない集計は部分値として扱う。CPU時間欠測時のp95は取得できたサンプルだけから計算する。公開判定には対象の全実行種別の計測をそろえる。
4. 15日間の検証ではログ保持期間内に毎日書き出し、ファイル名にUTC日付を付けて保存する。通常日・復旧日の比較には、それぞれUTCの丸1日を含む時間範囲を取得し、`cronDays` の実行件数と課金行数をダッシュボードと照合する。2026年12月1日からFreeのログはアカウント合計0.5 GB/日、保持期間7日。ログが取り込み上限に達した日の使用量は、欠落を確認してから採用する。[Cloudflare Observabilityの利用枠](https://developers.cloudflare.com/observability/pricing/)

### 5,000照会/日の無料枠を試算する

[入力例](../scripts/release/budget.example.json)を `.tmp/release/budget-input.json` にコピーし、架空の数値を次の実測値に置き換える。

| 入力 | 使用する値 |
| --- | --- |
| `queries` | 操作別に、成功したWebの未命中・バイパスとMCPの `maxRowsReadPerRequest` の最大値。履歴の予算には毎時 `history` と日別 `dailyHistory` のうち大きい値を使う。1照会あたりのWorkersリクエスト数には、想定する接続頻度でMCPの初期化・通知・一覧・ストリームも加える。 |
| `normalDay`・`recoveryDay` | 照会を除く各日のWorkers実行数、D1読み書き行数、R2 Class A・B操作数。`cronDays` の合計とCloudflareの計測を照合する。 |
| `powdercrawlStorage`・`otherAccountUsage` | 毎時・日別の期限処理前後を含むD1のピーク容量（バイト）、R2の30日保存量（GB-month）、同じアカウントの他用途の使用量。 |
| `recoveryDaysIn30Days`・`measurementNote` | 30日間に想定する復旧日数、計測期間、数値の出典、MCP接続頻度の根拠。 |

```sh
node scripts/release/budget.mjs .tmp/release/budget-input.json > .tmp/release/budget-report.json
```

通常日・復旧日の使用率と、照会比率を保ったまま80%・100%枠内で処理できる最大照会件数を確認する。終了コードは予算内が0、80%超過が1、入力不備が2。公開の判断には、CPU、実CSVとの一致、欠落復元、期限削除の実測結果も使う。

### ローカルでの規模試験

`YYYYMMDDHH00-識別子.csv` 形式の実ファイルを連続24時間分そろえ、`npm run build` 後に `npm run test:replay -- /path/to/csv` を実行する。3時点の取りこぼしを通常の補完処理で回復し、全地点の積雪深・24時間降雪量と品質コードを元ファイルに照合する。次に同日分の実測行を隔離したD1内で15日規模に展開し、期限削除・履歴境界・最大件数の照会コストを確認する。

同じディレクトリに24時点のアメダス全国データを `YYYYMMDDHH00-amedas.json` の名前で置くと、1時間降雪量とアメダス品質コードの照合も実行する。ファイル名の日時はJST。

### 2026年11月30日の毎時データのローカル検証結果

日別・シーズン累積の追加前に、11月29日03時から30日02時（JST）までの全国CSVを使った。省いた29日03時・21時・30日00時を古い順に復元し、336地点 × 24時点の積雪深・24時間降雪量・各品質コードが元CSVと一致した。保存した原本は192件、19,782,946バイト。無変更の同時刻再実行でD1書き込みとR2 PUTはともに0件だった。

| ローカルで計測した処理 | サンプル数 | 経過時間 中央 / p95 / 最大 | D1読み取り / 書き込み |
| --- | ---: | --- | --- |
| 1時間分の新規取り込み | 21 | 37 / 41 / 50 ms | 各回688 / 676行 |
| 欠落1時間の復元 | 3 | 40 / 42 / 42 ms | 737〜741 / 676行 |
| 15日目の期限削除 | 1 | 49 / 49 / 49 ms | 16,496 / 8,112行 |

15日目の削除後は112,896観測行、D1全体は57,466,880バイトだった。R2は通常時の原本だけなら14日で約277 MB、30日で5,760 PUTと見込む。訂正時は変更された原本を追加保存する。

| 全件キャッシュ未命中の照会 | D1読み取り行 / 件 | 仮定する件数 / 日 |
| --- | ---: | ---: |
| 全国ランキング100件 | 675 | 2,000 |
| 観測所検索「長野」 | 672 | 1,000 |
| 白馬の最新値（3日前比・7日前比を含む） | 9 | 1,000 |
| 白馬の毎時履歴336時間 | 676 | 1,000 |

最新値の9行は比較に使う両端の実測値がそろう場合。端点が欠測なら同じ地点の直近7日分を読み、実測で確認できる区間を探す。1地点に169時点を保存し、3日前の積雪深を欠測にしたローカル試験では、最新値の照会全体で350行を読んだ。

共通照会の合計は2,707,000行/日。Webのキャッシュ対象URLには世代確認の1行/件が加わる。上の利用比率を維持した場合、照会だけでD1の日次500万行に達する目安は約9,235件/日で、80%基準は約7,388件/日。実際の余裕は収集・期限削除・MCP初期化・アカウントの他用途を加えて判定する。

Wrangler のローカルサーバーから気象庁にも接続した。30日02時JSTの白馬の積雪深0 cmと、長野県の24時間降雪量1位・信濃町17 cm（対象13、除外0）を実際のMCPクライアント、HTML、Markdownで照合した。どちらの値も品質8だった。英字の観測所名は気象庁マスターのカナのローマ字表記。白馬の毎時CSV地点番号は48141、積雪マスター番号は48920である。

### 期間別降雪量ランキングのローカル検証結果

2026年12月1日05時（JST）の全国CSVと336地点の観測所マスターをローカルD1に投入した。3・6・12・24・48・72時間の各期間で、全国上位100地点の番号・現在値・品質が元CSVの並びと一致した。同じデータに対する変更前後の24時間順位も一致した。D1の `meta.rows_read` は変更前の24時間と変更後の全6期間で、全国100件の照会1回につき675行だった。

### 日別・シーズン累積のローカル検証結果

11月29日の全国CSV 3種をローカルWorkerに取り込み、336地点すべてで日最深積雪、24時間降雪量の日最大値、シーズン累積降雪量の値・品質コードが配信元の列と一致した。白馬は順に1 cm、1 cm、68 cm（11月1日〜29日）で、いずれも品質8だった。3原本の合計は95,253バイト。シーズン累積値を取得済みの白馬の最新照会では、累積値の読み取りにD1の2行が加わる。

### 1時間降雪量のローカル検証結果

同じ24時間のアメダス全国データを追加し、336地点×24時間の8,064件で、降雪量、品質フラグ、欠測などの状態を原本と照合した。3時点を飛ばして補完し、15日目の期限削除後に1時間降雪量が112,896行（336地点×336時間）残ることを確認した。この条件で毎時履歴336時間の読み取りは1,684行、上記の照会5,000件/日の仮定では合計3,718,000行/日となった。

公開判定は保留。表の時間はローカルで通信待ちを含む経過時間。Cloudflare Free上のCPU分布、72時間連続運転、毎時14日・日別30日の保持が定常状態に達した容量と課金行数、R2ライフサイクル、アカウント全体の残量を検証環境で計測する。
