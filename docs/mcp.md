# MCP・ChatGPT連携

ツールの検索条件と順位付けは[観測所検索・ランキング](search-and-rankings.md)、結果に含める品質と鮮度は[指標・品質・鮮度](data-methodology.md)、履歴の上限は[データ保持ポリシー](data-collection.md#データ保持ポリシー)を参照。

## MCP仕様

### 提供ツール

`/mcp` の `tools/list` は次の8本を返す。各ツールの `title` には、クライアントに表示する英語の名前を含める。

| Tool | 機能 |
|---|---|
| search_stations | 観測所検索 |
| find_nearby_stations | 指定座標の半径内にある観測所を距離順に取得 |
| get_latest_observations | 積雪深、各期間の降雪量、シーズン累積降雪量と[積雪深の3日前比・7日前比](data-methodology.md#観測所の積雪深変化量)の取得 |
| get_observation_history | 毎時・日別時系列取得 |
| get_statistics | 指定期間の毎時積雪深の最小・最大・平均と充足率の取得 |
| search_observations | 地域・標高・積雪深・期間降雪量の複合条件検索 |
| get_rankings | 指定期間の降雪量ランキングの取得 |
| compare_stations | 選択した複数の観測所の積雪深と期間降雪量を同一時刻で比較 |

### 観測所の検索と比較

`find_nearby_stations` は `latitude`・`longitude`（十進表記の度）、`radius_km`（既定50、0より大きく200以下）、`limit`（既定20、1〜100）を受け取る。結果の `stations` は各地点の `station` と指定座標からの距離 `distanceKm` を含む。`total` は半径内の全件数。山やスキー場の座標は呼び出し側で指定する。

`compare_stations` の `station_ids` に異なる2〜10件の観測所番号を指定すると、共通の `observedAt` における地点別の積雪深（`rows[].observation.snowDepth`）と指定期間の降雪量（`rows[].snowfall`）を返す。該当する観測所がない番号は `missingStationIds` に入る。たとえば白馬と関山を比較するには、それぞれの番号を `search_stations` で取得し、`period_hours` に6を指定すると直近6時間の降雪量を比較できる。

`search_observations` は `region`、標高の上下限（`min_elevation`・`max_elevation`、m）、積雪深の上下限（`min_snow_depth`・`max_snow_depth`、cm）、期間降雪量の上下限（`min_snowfall`・`max_snowfall`、cm）をAND条件で適用する。上下限は境界値を含む。`sort` は `snowfall`（既定）または `snow_depth`、`order` は `desc`（既定）または `asc`。`total` は `limit`（既定20、1〜100）を適用する前の一致件数。たとえば `{"region":"長野県","min_elevation":1000,"period_hours":3,"min_snowfall":1}` は、直近3時間の降雪量が1 cm以上ある標高1,000 m以上の地点を抽出する。

検索条件や並べ替えに使う指標はCSV品質8・5の数値に限り、期限切れの時刻は検索結果から除く。たとえば積雪深だけで並べ替えると、降雪量が欠測の地点も積雪深が有効なら対象になる。

### 期間降雪量とランキング

`get_rankings`・`compare_stations`・`search_observations` の `period_hours` は3・6・12・24・48・72から選び、省略時は24とする。応答の `hours` が採用した期間を示す。降雪量は気象庁の全国一括CSVにある期間別の現在値を使用する。`get_rankings` では各行の `reading` に選択期間の値、単位、品質、鮮度、出典が入る。`observation.snowfall24h` は指定期間にかかわらず24時間値を表す。[順位付け・除外条件](search-and-rankings.md#ランキング共通仕様)

### 地点の最新値と履歴

`get_latest_observations` の `observation.snowfallPeriods` は3・6・12・24・48・72時間の降雪量の配列で、各要素に期間（`hours`）と指標の値・品質・状態・鮮度・出典を含む。対象期間の終了は `observation.observedAt`。24時間値は既存の `observation.snowfall24h` でも取得できる。

`get_latest_observations` の `snowDepthChanges` は期間（`hours`）、積雪深の差（`value`、cm）、比較に使う2時点（`start`・`end`）を返す。各時点には対象の観測時刻と積雪深の値・品質・状態・出典を含む。算出不可の場合は差を `null` とする。

`zeroAssumedAt` が `start` または `end` のとき、期間全体の差は該当する端点の欠測を0 cmと仮定した参考値で、端点の観測値は `null` のまま返す。仮定を使わない場合は `zeroAssumedAt` が `null` になる。`observedSpan` がある場合、その `value` は `observedSpan.start` から `observedSpan.end` までの実測に基づく差（cm）であり、この2時点の日時を添えて利用する。

`get_latest_observations` の `seasonSnowfall` は気象庁のシーズン累積降雪量、起算日、集計終了日、品質、鮮度、出典を返す。収集前は `null`。

観測所の最新値の `observation.snowfall1h` と毎時履歴の `observations[].snowfall1h` は[1時間降雪量](data-methodology.md#1時間降雪量)を返す。値 `value` の単位はcm。終了時刻 `observedAt`、取得時刻 `fetchedAt`、公開時刻 `publishedAt`、出典 `sourceUrl`、品質 `quality`、状態 `state`、鮮度 `freshness` はこの指標のものを使う。最新値では積雪深の基準時刻と異なる場合がある。`qualitySystem` は `amedas_aqc`。未取得や欠測時の値は `null`。

「白馬で直近3時間に何cm降ったか」には、`get_latest_observations` に `station_id: "48141"` を指定し、`observation.snowfallPeriods` の `hours: 3` を読む。時間ごとの内訳には `get_observation_history` を `hours: 3` で使い、各 `snowfall1h.observedAt` が対象区間に入ることを確かめる。[毎時値から合計を求める条件](data-methodology.md#1時間降雪量)

`get_observation_history` は既定で毎時履歴を返す。`interval: "daily"` と `days`（既定7、1〜30）を指定すると、JSTの対象日ごとの `snowDepthMax` と `snowfall24hMax` を古い順に返す。記録のない日も保持し、数値を `null` とする。`availableFrom`・`availableTo` は指定期間内に保存された最初・最後のJST日付。指標の意味は[日別履歴とシーズン累積降雪量](data-methodology.md#日別履歴とシーズン累積降雪量)を参照。

### 地点の期間統計

`get_statistics` は `station_id` と直近の時間数 `hours`（既定168、1〜336）を受け取り、毎正時の積雪深を集計する。`start`・`end` が対象の観測時刻、`unit` が cm を示す。`snowDepth.min`・`max`・`mean` はそれぞれ有効値の最小・最大・算術平均。有効値が0件ならいずれも `null` になる。

`snowDepth.expectedCount` は対象時間数、`validCount` は数値がありCSV品質が8または5の観測数、`coverage` はその割合（0〜1）。`quasiNormalCount` は集計に含めた品質5の件数。`freshness` は期間内で最後に有効な積雪深を観測した時点の鮮度を示し、有効値が0件なら `missing` となる。統計値を引用するときは対象期間と充足率を添え、品質5を含む場合はその旨を示す。`historyUrl` から元の毎時履歴を参照できる。

### 共通仕様

- Transport: Streamable HTTP
- Endpoint: /mcp
- 認証不要
- 読み取り専用
- Structured Content対応
- 出力スキーマを定義する。
- データ出典を含める。
- 参照ページURLを含める。
- 観測時刻を含める。
- データ品質を含める。
- データ鮮度を含める。
- 履歴のデフォルト取得期間は72時間とする。
- データ保持期間を超える取得は行わない。

単発のツール照会は、接続元の利用枠を1回分消費する。互換モードで複数のツールをまとめて呼ぶ場合は、データを照会するツールごとに1回分を消費する。接続元IPが取得できないMCPリクエストには共通の枠を使う。[利用枠の設定](operations.md#github-actionsからデプロイする)

リクエストの受付時に枠を使い切っていれば、HTTP 429 と `Retry-After` を返す。バッチ処理の途中で枠を使い切った場合は、超過した照会に `isError: true` と再試行までの秒数を返す。受け付けた照会の結果は同じバッチで受け取れる。

Toolの説明にはパウダースキー、スノーボード、バックカントリー、新雪、降雪量ランキングなどの利用目的を自然に含める。

独自のパウダー評価Toolは提供しない。

## ChatGPT Plugin仕様

- ChatGPTからMCPの機能を利用できるようにする。
- 独自のリッチUIは提供しない。
- ChatGPT標準のテキスト・テーブル・グラフ表示を活用する。
- 自然言語によるデータ検索・比較・分析に対応する。
- 自サービスのWebページを情報源として参照できるようにする。

### 本番用プラグインのパッケージ

リポジトリのルートで次を実行すると、ChatGPTの申請に使う **Powdercrawl** のZIPを生成する。

```sh
npm run package:chatgpt
unzip -Z1 .tmp/powdercrawl.zip
```

`.tmp/powdercrawl.zip` は、[掲載情報・審査用テストケース](../plugins/powdercrawl/plugin.json)、[MCP接続定義](../plugins/powdercrawl/mcp.json)、アイコン、[利用手順](../plugins/powdercrawl/skills/powdercrawl/SKILL.md)を収録する。接続先は認証不要の `https://powdercrawl.com/mcp`。ディレクトリに表示する開発者名は、プライバシーポリシーの運営者名と同じ `codemountains` とする。ツールはすべて読み取り専用のため、`capabilities` は `["Read"]` とする。英語の接続ガイド、利用規約、プライバシーポリシーを掲載情報に指定し、サポートは[英語の問い合わせ窓口](https://powdercrawl.com/en/privacy#contact)に案内する。ZIPの生成後、本番ドメインの確認は[運用手順](operations.md#chatgptのドメイン確認トークンを設定する)、審査・公開の進捗は [Issue #11](https://github.com/codemountains/powdercrawl/issues/11) を参照。

### ステージングの個人用プラグイン

**Powdercrawl (Staging)** は、ステージングの8本の読み取り専用ツールをChatGPTから試すための個人用プラグイン。[ステージングURLの設定手順](operations.md#ステージングurlを手元で設定する)に従い、手元のシェルで `POWDERCRAWL_URL` を設定する。手動接続には、このURLの末尾に `/mcp` を付けたものを使う。通信方式はStreamable HTTP、認証は「なし」を選ぶ。

#### ChatGPT WorkのWeb版で接続する

1. ChatGPTの「プラグイン」で **Powdercrawl Staging MCP** を探す。同じステージングURLに接続済みなら、手順3に進む。初回は「追加」→「カスタムMCPサーバーを追加」を開く。
2. 名前に **Powdercrawl Staging MCP**、サーバーURLに上記のステージング接続先を入力し、認証は「なし」を選ぶ。接続先とリスクを確認し、「プラグインとして作成」で登録して接続する。
3. ChatGPT Workで新規チャットを開き、`@` から **Powdercrawl Staging MCP** を選ぶと、下記の質問を試せる。

#### 日英の紹介文・質問例を含む個人用ZIP

Plugin Creatorで **Powdercrawl Staging MCP** のソースから `.app.json` を取得する。`apps` の中からこの接続の `id` を読み取り、個人用プラグイン **Powdercrawl (Staging)** に同じ接続を指定する。

[Powdercrawl スキル](../plugins/powdercrawl/skills/powdercrawl/SKILL.md)の原本は、プラグインのルートにある `skills/powdercrawl/SKILL.md` に置く。エージェント向けの接続・操作手順と質問例は英語で記述する。個人用・公開用の両方のZIPに同じパスで収録し、インストール後のセットアップにも `onboardingSkill` でこのスキルを指定する。Web サイトはビルド時に同じ原本をコピーして `/agent-onboarding/SKILL.md` で配信する。

`POWDERCRAWL_URL` を設定したシェルで、確認したApp IDを環境変数 `POWDERCRAWL_APP_ID` に設定し、リポジトリのルートで次を実行する。個人用ZIPには既存の接続を参照する `.app.json` が加わる。App IDと個人用ZIPはコミット対象から外す。

```sh
node scripts/package-chatgpt-plugin.mjs --app-id "$POWDERCRAWL_APP_ID"
unzip -Z1 .tmp/powdercrawl-staging-personal.zip
```

Plugin Creatorで個人用プラグイン **Powdercrawl (Staging)** を探す。登録済みならこのZIPで既存のリリースを更新する。接続先URLを含む旧ZIPから切り替える場合は、更新で残る旧サーバー宣言（ファイル一覧の `mcp.json` と `.mcp.json`）を取り除き、更新後の接続先が1件であることを確認する。初回は個人用として登録する。ChatGPT Workのプラグイン一覧を再読み込みし、ステージングMCPが接続済みであることと、個人用プラグインの更新内容を確認する。新規チャットで `@` から **Powdercrawl (Staging)** を選んで質問する。

ステージングで本番と同じZIP形式を試すには、`POWDERCRAWL_URL` を設定したシェルで `npm run package:chatgpt -- --staging` を実行する。`.tmp/powdercrawl-staging.zip` にはステージングのURLを指定した `mcp.json` と、対応する接続手順が入る。

### ChatGPTでの動作確認

| 質問 | 確認する内容 |
|---|---|
| 白馬の積雪深は3日前から何cm変わった？ / How has snow depth at Hakuba changed over the past three days? | `search_stations` で白馬（48141）を特定し、`get_latest_observations` の72時間の差を確認する。回答の開始・終了時刻、増減の向き、cmが観測所ページの3日前比と一致する。 |
| 白馬で直近3時間に降った雪を1時間ごとに教えて。 / How much snow fell each hour at Hakuba over the last three hours? Answer in English and cite the English hourly history. | `get_observation_history` に白馬の番号と `hours: 3` を渡す。各行の1時間降雪量（`snowfall1h.value`、cm）と対象区間の終了時刻（`snowfall1h.observedAt`、JST表示）を毎時履歴ページと照合する。欠測は欠測と表示し、各値の出典にはAMeDASの `snowfall1h.sourceUrl` を使う。 |
| 長野県で過去24時間の降雪量が多い上位3地点は？ / Which three stations in Nagano Prefecture recorded the most snowfall in the past 24 hours? | `get_rankings` に `region: "長野県"`、`period_hours: 24`、`limit: 3` を渡す。地域ランキングの同じ基準時刻で、順位（同順位を含む）・地点・値・単位を照合する。 |

各回答が引用したPowdercrawlのページを開き、ツールが返した `url` と一致することを確認する。英語で質問したときはツールに `lang: "en"` を指定し、回答の引用先が `/en/` 以下の対応する観測所・履歴・ランキングのページであることを確認する。観測値は更新されるので、Webの基準時刻とMCPの観測時刻が異なるときは再度取得して照合する。

欠測を含む3日前比は `zeroAssumedAt` を確認する。欠測側を0 cmと仮定した場合は、その仮定と「参考値」を回答に添える。`value` が `null` の場合は算出不可とする。実測の範囲を併記する場合は `observedSpan` の2時点を示す。

ローカルでは `npm run build` の後に `npm run test:e2e` を実行すると、固定データで欠測・同順位を再現し、MCPと日英のWeb表示を照合できる。

[仕様一覧に戻る](product-spec.md#仕様一覧)
