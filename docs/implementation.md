# 技術構成・検証事項

収集ジョブの起動時刻、再試行、欠落補完の対象期間は[データ更新仕様](data-collection.md#データ更新仕様)を参照。

## 技術スタック

初回公開の実行基盤はCloudflareに決定した。Freeプランで公開できるかは、[実環境での計測](operations.md#cloudflareでの検証)で判断する。

- TypeScriptを開発言語とし、Cloudflare Workersで実行する。
- HonoでHTML・Markdownのルーティングと配信を実装する。`/mcp` はMCP TypeScript SDKとCloudflareの `createMcpHandler` を使い、ステートレスなStreamable HTTPで提供する。
- CSV収集、正規化、集計もTypeScriptで実装する。HTML、Markdown、MCPでデータ取得と集計ロジックを共有する。
- トップページの[観測所検索候補](web.md#人間向けページ)にはPagefindを使う。ビルド時にD1マイグレーションの観測所マスターから日英の索引を作り、Workers Static Assetsで配信する。索引には地点情報を収録し、積雪深・降雪量は観測所ページでD1から取得する。
- 正規化データはD1、Raw CSVはR2 Standardに保存する。欠落補完は観測時刻1時間分を1実行単位とする。1時間降雪量は、[アメダス全国JSON](data-collection.md#降雪データ)を独立したCron起動で取得し、対象地点の値・品質と更新時刻をD1に保存する。

## リポジトリ構成

- `apps/worker/` はWeb・MCPの配信、Cronによる観測値の取り込みと観測所マスターの更新を担う。ルートの `wrangler.jsonc` を使い、ステージングと本番それぞれに1つのWorkerとしてデプロイする。[環境ごとのリソースとデプロイ手順](operations.md#github-actionsからデプロイする)
- `packages/snow-data/` はD1の照会、気象庁CSV・アメダスJSONの解析と出典URLの生成、観測所マスターの結合を提供する。Worker・初期データ生成・実データの再生試験から同じ実装を利用する。
- `scripts/release/` には公開判定用のCLI、`tests/scenarios/` にはE2Eと再生試験、`tests/support/` にはローカルWorkerの起動やD1の初期化に使うコードを置く。実行手順は[開発と公開判定](operations.md)を参照。

## 実CSVで確認した範囲

2026年11月29日03:00から30日02:00（JST）までの毎時CSV 8種類、計192ファイルを取得した。積雪観測所336地点の24時間分をローカルに取り込み、意図的に飛ばした3時点を時刻指定CSVから復元した。同じデータを再実行したときのD1書き込みは0行だった。

実CSV 1時間分の解析・正規化・SQLパラメーター生成は、ローカルの `workerd` で平均3.4〜3.6 msだった。無料枠での運用可否は、取得・保存を含む毎時ジョブをCloudflare上で計測して判断する。

2026年11月30日00時（JST）のアメダス全国JSONを別途照合した。マスターの336地点のうち、1時間降雪量は329地点に数値があり、7地点が欠測だった。白馬は0 cm（AQC 0）、新得は欠測（AQC 6）。[実データの抜粋](../tests/fixtures/jma/202611300000-amedas.json)

## 検証事項

本仕様には、確定済みの方針と推奨仕様案が含まれる。

以下は実装前に検証する。

- 気象庁CSVの実ファイルと列定義
- 各CSVの取得URLと更新周期
- 気象庁のデータ利用条件
- 観測項目の充足率
- CSVの継続取得の安定性
- 欠測・訂正・季節休止時の処理
- 保持期間の境界における集計処理
- MCPクライアントとの互換性
- ChatGPT Pluginの公開要件

日本語・英語対応、認証不要、山・スキー場マスターの不採用、更新スケジュール、鮮度判定基準などは推奨仕様案とする。

[仕様一覧に戻る](product-spec.md#仕様一覧)
