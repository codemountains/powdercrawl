---
name: powdercrawl
description: 日本の気象庁観測所の積雪深、降雪量、履歴、地域別ランキングを調べる。Use Powdercrawl for snow depth, hourly snowfall and regional snowfall rankings at weather stations in Japan.
---

# Powdercrawl

## 接続する

使える Powdercrawl プラグインや MCP 接続があれば、質問に合うツールをそのまま呼ぶ。新しく接続するときは、次の手順を使う。

1. Powdercrawl の Web サイトでこの文書を開いた場合は、同じオリジンの `/mcp` を使う。GitHub やローカルコピーから読んだ場合は、対象サイトの `/docs/mcp` で接続先を確認する。ステージングで試す場合の URL は `https://powdercrawl-staging.codemountains-dev.workers.dev/mcp`。
2. クライアントのリモート MCP 設定に URL を入力し、Streamable HTTP、認証「なし」で接続する。ChatGPT Work の Web 版では「プラグイン」→「追加」→「カスタム MCP サーバーを追加」から登録し、接続したプラグインを新規チャットで選ぶ。
3. 接続を確かめるには、`search_stations` を次の引数で呼ぶ。`stations` に長野県の白馬（観測所番号 `48141`）が含まれれば検索できている。

   ```json
   {"query":"白馬","region":"nagano","lang":"ja"}
   ```

## 質問に合うツール

| 質問 | ツールと読み取る値 |
| --- | --- |
| 観測所を探す | `search_stations` に地点名・番号・地域を渡す。候補の名前・都道府県を確かめ、`stations[].id` を次の照会に使う。 |
| 最新の積雪深、期間降雪量、3日前・7日前比 | `get_latest_observations` の `observation.snowDepth`、`observation.snowfallPeriods` の指定時間、`snowDepthChanges` をそれぞれ使う。 |
| How much snow fell each hour at Hakuba over the last three hours? | `get_observation_history` に `{"station_id":"48141","hours":3,"lang":"en"}` を渡す。各行の `snowfall1h.value` と同じ指標の終了時刻 `snowfall1h.observedAt` を使う。日別の推移には `interval: "daily"` と `days` を指定する。 |
| 長野県で過去24時間の降雪量が多い上位3地点は？ | `get_rankings` に `{"region":"nagano","period_hours":24,"limit":3,"lang":"ja"}` を渡す。共通の `observedAt` と各行の `rank`・`station`・`reading` を使い、同順位を保つ。 |

たとえば「白馬の積雪深は3日前から何cm変わった？」には、`get_latest_observations` に `{"station_id":"48141","lang":"ja"}` を渡す。`snowDepthChanges` の `hours: 72` を選び、`start.observedAt` と `end.observedAt` の2時点、`value` の増減（cm）を示す。

緯度・経度から近い順に探すときは `find_nearby_stations`、標高や積雪深など複数条件で絞るときは `search_observations` を使う。複数地点を同じ時刻で比べるには `compare_stations`、1地点の積雪深の最小・最大・平均と観測数には `get_statistics` を使う。

## 数値と出典を示す

- `lang` は日本語なら `ja`、英語なら `en`。回答には観測所名、指標と期間、観測時刻（JST）、単位（cm）を添え、応答の `url` を参照ページとして引用する。各観測値の `sourceUrl` があれば気象庁の出典も添える。
- `value` が `null` なら `state` に沿って欠測・現象なし・季節休止などを示す。積雪深の差で `zeroAssumedAt` が `start` または `end` の場合は、該当する端点を「欠測、0 cmと仮定」と明記し、差を参考値として示す。`observedSpan` があれば、その開始・終了日時を添えて実測で確認できた差を示す。
- `freshness` が `delayed` や `stale` の値には遅延・期限切れを添える。CSVの品質5、公式1時間降雪量のAQC 1は準正常値と明記する。毎時値を合計する場合は、対象期間のすべての時間が連続し、AQC 0または1の数値がそろっていることを確かめる。

## MCP が使えない場合

Markdown を読むだけなら、接続設定を変更せずに対象の Powdercrawl サイトから直接取得できる。HTML ページのパス末尾に `.md` を付け、言語、観測所、期間、件数などの条件を保つ。白馬の英語の毎時履歴は `/en/stations/48141/hourly.md?hours=3`、長野県の上位3地点は `/regions/nagano/rankings/snowfall/24h.md?limit=3`。ページ冒頭の同条件の HTML リンクと各行の気象庁の出典を引用する。
