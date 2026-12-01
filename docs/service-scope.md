# サービス仕様

製品の目的と評価指標は[製品仕様](product-spec.md)を参照。

利用者向けに公表する[利用規約](../apps/worker/src/web/terms.ts)と[プライバシーポリシー](../apps/worker/src/web/privacy.ts)は、日英ともに同じ本文からHTMLとMarkdownを配信する。[公開URLと導線](web.md#人間向けページ)

## サービス利用仕様

| 項目 | 方針 |
|---|---|
| Webサイト | 無料 |
| MCP Server | 無料 |
| ChatGPT Plugin | 無料 |
| ユーザー登録 | 不要 |
| ログイン | 不要 |
| 有料プラン | なし |
| 広告 | なし |
| 対応言語 | 日本語・英語 |
| 対象地域 | 日本全国 |
| パーソナライズ | なし |
| お気に入り | なし |
| 通知 | なし |
| ユーザー情報の保存 | 原則行わない |
| レート制限 | 過剰利用防止目的のみ |

## サービスの責務

### 自サービス

- Collect — データ収集
- Normalize — データ正規化
- Validate — データ検証
- Calculate — データ計算
- Aggregate — データ集計
- Search — データ検索
- Compare — データ比較
- Serve — データ配信

### AIクライアント

- Interpret — データ解釈
- Analyze — データ分析
- Visualize — データ可視化
- Recommend — 滑走候補の提示
- 外部の気象予報との組み合わせ
- 山名・スキー場名からの座標特定

### ユーザー

- 最終的な滑走先の決定
- 現地状況の確認
- 安全性の判断

## データ利用・免責事項

- 気象庁の著作物の再利用は[気象庁ホームページの利用規約](https://www.jma.go.jp/jma/kishou/info/coment.html)に従う。観測値などの数値データは[公共データ利用規約（第1.0版）](https://www.digital.go.jp/resources/open_data/public_data_license_v1.0)の適用対象外で、自由に利用できる。
- Powdercrawlの計算値（積雪深の変化量、ランキングなど）も、商用を含め自由に利用できる。
- 気象庁をデータ出典として明示する。
- データの加工・集計を行った旨を明示する。
- 観測値と独自の計算値を区別する。
- 観測地点の値を山頂やゲレンデ上部の観測値として扱わない。

以下の事項は保証しない。

- パウダースノーの存在
- 雪質
- 滑走適性
- 滑走の安全性
- 雪崩リスク
- スキー場の営業状況
- リフトの運行状況
- 気象庁観測所と実際の滑走斜面の状況の一致

## ライセンス

利用者向けの説明は[利用規約](../apps/worker/src/web/terms.ts)に掲載する。

- ソースコードは、ページの文章・デザインを含めて[Apache License 2.0](../LICENSE)で公開する。著作権表示は[NOTICE](../NOTICE)に記載する。
- Powdercrawlの名称とロゴはライセンスの対象外とする。出典を示すための名称の使用は認める。対象外のロゴ画像は `apps/worker/public/powdercrawl-icon.svg`、`apps/worker/public/powdercrawl-icon.png`、`plugins/powdercrawl/assets/powdercrawl-icon.png` とする。
- 同梱する第三者の素材には、それぞれのライセンスを適用する。

| 素材 | ライセンス |
|---|---|
| 接続ボタンの ChatGPT、Claude、Grok Bot、Muse の公式ロゴ | 各ブランドの権利者に帰属する。[同梱の出典一覧](../apps/worker/public/clients/LICENSE.txt)を参照。 |
| `apps/worker/public/clients` の `cursor.svg` と `github.svg`（Lobe Icons） | MIT（同梱の `LICENSE.txt`）。各ブランドのマークはそれぞれの権利者に帰属する。 |
| `apps/worker/public/fonts` のGeist | SIL Open Font License 1.1（同梱の `Geist-OFL.txt`） |
| ビルド時に生成する `apps/worker/public/pagefind` | MIT（ビルド時に `LICENSE.txt` を同梱する） |

## 対象外

以下は製品仕様に含めない。

- 気象庁以外のデータソース
- 複数データソースを想定した抽象化
- 長期データアーカイブ
- 過年度データの収集
- 過年度比較
- 気象予報
- 独自の気象予測
- 独自のパウダースコア
- 独自の雪質評価
- 独自の滑走適性評価
- 独自の異常値判定アルゴリズム
- 山マスター
- スキー場マスター
- インタラクティブマップ
- グラフ
- ダッシュボード
- 自社LLM
- 自社AIチャット
- 開発者向け公開REST API
- SDK
- CLI
- ユーザー登録
- ログイン
- お気に入り
- 通知
- 広告
- 有料プラン
- 将来の機能追加を前提とした設計・実装

[仕様一覧に戻る](product-spec.md#仕様一覧)
