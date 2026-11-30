# MCP・ChatGPT連携

ツールの検索条件と順位付けは[観測所検索・ランキング](search-and-rankings.md)、結果に含める品質と鮮度は[指標・品質・鮮度](data-methodology.md)、履歴の上限は[データ保持ポリシー](data-collection.md#データ保持ポリシー)を参照。

## MCP仕様

### 提供ツール

| Tool | 機能 |
|---|---|
| search_stations | 観測所検索 |
| find_nearby_stations | 近傍観測所検索 |
| get_latest_observations | 最新観測値と観測所の[積雪深の3日前比・7日前比](data-methodology.md#観測所の積雪深変化量)の取得 |
| get_observation_history | 毎時・日別時系列取得 |
| get_statistics | 指定期間の集計値取得 |
| search_observations | 複合条件検索 |
| get_rankings | ランキング取得 |
| compare_stations | 複数観測所比較 |

`get_latest_observations` の `snowDepthChanges` は期間（`hours`）、積雪深の差（`value`、cm）、比較に使う2時点（`start`・`end`）を返す。各時点には対象の観測時刻と積雪深の値・品質・状態・出典を含む。算出不可の場合は差を `null` とする。

`zeroAssumedAt` が `start` または `end` のとき、期間全体の差は該当する端点の欠測を0 cmと仮定した参考値で、端点の観測値は `null` のまま返す。仮定を使わない場合は `zeroAssumedAt` が `null` になる。`observedSpan` がある場合、その `value` は `observedSpan.start` から `observedSpan.end` までの実測に基づく差（cm）であり、この2時点の日時を添えて利用する。

`get_latest_observations` の `seasonSnowfall` は気象庁のシーズン累積降雪量、起算日、集計終了日、品質、鮮度、出典を返す。収集前は `null`。

観測所の最新値の `observation.snowfall1h` と毎時履歴の `observations[].snowfall1h` は[公式1時間降雪量](data-methodology.md#公式1時間降雪量)を返す。値 `value` の単位はcm。終了時刻 `observedAt`、取得時刻 `fetchedAt`、公開時刻 `publishedAt`、出典 `sourceUrl`、品質 `quality`、状態 `state`、鮮度 `freshness` はこの指標のものを使う。最新値では積雪深の基準時刻と異なる場合がある。`qualitySystem` は `amedas_aqc`。未取得や欠測時の値は `null`。

「白馬で直近3時間に何cm降ったか」には、`search_stations` で白馬を選び、`get_observation_history` に `station_id: "48141", hours: 3` を指定する。[合計できる条件](data-methodology.md#公式1時間降雪量)を満たす3件の `snowfall1h.value` を足し、対象の時間帯を添える。

`get_observation_history` は既定で毎時履歴を返す。`interval: "daily"` と `days`（既定7、1〜30）を指定すると、JSTの対象日ごとの `snowDepthMax` と `snowfall24hMax` を古い順に返す。記録のない日も保持し、数値を `null` とする。`availableFrom`・`availableTo` は指定期間内に保存された最初・最後のJST日付。指標の意味は[日別履歴とシーズン累積降雪量](data-methodology.md#日別履歴とシーズン累積降雪量)を参照。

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
- 過剰なデータ取得を防止する。

Toolの説明にはパウダースキー、スノーボード、バックカントリー、新雪、降雪量ランキングなどの利用目的を自然に含める。

独自のパウダー評価Toolは提供しない。

## ChatGPT Plugin仕様

- ChatGPTからMCPの機能を利用できるようにする。
- 独自のリッチUIは提供しない。
- ChatGPT標準のテキスト・テーブル・グラフ表示を活用する。
- 自然言語によるデータ検索・比較・分析に対応する。
- 自サービスのWebページを情報源として参照できるようにする。

[仕様一覧に戻る](product-spec.md#仕様一覧)
