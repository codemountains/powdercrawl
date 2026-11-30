# Web配信

データページの数値は[指標・品質・鮮度](data-methodology.md)、順位は[ランキング仕様](search-and-rankings.md#ランキング仕様)に従う。AIクライアントから直接検索するための接続仕様は[MCP・ChatGPT連携](mcp.md)を参照。

## Webサイト仕様

### 基本方針

- AIによるWeb検索・URL参照・データ取得に特化する。
- 人間向けの閲覧画面は必要最低限とする。
- データページはテキストとテーブルを中心とする。
- 過度な装飾を行わない。
- グラフやダッシュボードは設けない。
- JavaScriptに依存せず情報を取得できるようにする。
- ヘッダーには雪の結晶と舞う粉雪のアイコンを表示する。端末で動きを減らす設定が有効なときは静止させる。
- ヘッダーの「Powdercrawl」には、サイトから配信する Geist（ウェイト550）を使う。

### 人間向けページ

日本語・英語のトップページでは、ナビゲーション、見出し、観測所検索を順に配置する。PCではヘッダー、モバイルではナビゲーションメニューから、[PowdercrawlのGitHubリポジトリ](https://github.com/codemountains/powdercrawl)に移動できる。水色を主な操作と見出しのアクセントに使う。検索欄は1行とし、右端の矢印ボタンまたはEnterキーで観測所を検索できる。

ページの背景は外側の余白、ヘッダー、本文、フッターまで白で統一する。トップページの主見出しのすぐ上に、淡い水色の丸角バッジ「AI-READY DATA」を中央揃えで表示する。見出しと観測所検索の左右には、積雪計を模した淡い水色の目盛りを添える。狭い画面では目盛りを短くする。

紹介文と検索欄の間には、「Powdercrawl に接続」メニューを中央に置く。メニューの各項目は表示のみとし、接続手順はMCPガイドで案内する。

検索欄に続いて、ChatGPTで `@Powdercrawl` に質問する2つの会話例を表示する。白馬の直近6時間・12時間の降雪量を答える例と、中部の過去24時間降雪量の上位5地点を比較して白馬をすすめる例を用意する。

各会話は空の入力欄から始まり、`@Powdercrawl` と質問文が1文字ずつ入力される。入力欄が空の間は「AI に聞く」（英語版は「Ask AI」）を表示する。送信すると質問が会話に表示され、Powdercrawlへの問い合わせ中の表示を経て回答が現れる。2つ目の回答の後は最初の会話に戻って繰り返す。利用者は一時停止と再開ができる。動きを減らす設定またはJavaScriptを無効にした場合は、両方の質問と回答を静止表示する。Markdown版には両方の会話を掲載し、数値がサンプルであることを明記する。

読み上げでは、再生中も一時停止中も両方の質問と回答を順に読める。

会話例の下に、日英両方で6問の「FAQ」を掲載する。「Overview」には「Powdercrawl とは？」「AI-Ready Data とは？」をこの順で掲載する。続く「Getting Started」ではChatGPTとの接続とWebでの無料利用を、最後の「Snow Data」では積雪深と降雪量の違い、出典と更新頻度を案内する。各回答は質問を選ぶと開く。Markdown版はFAQ、カテゴリ、質問の順に見出しを入れ、すべての回答とリンクを掲載する。

HTMLページの共通フッターには、利用規約、プライバシーポリシー、お問い合わせをこの順に表示する。お問い合わせは表示のみとする。

| URL | 内容 |
|---|---|
| / | ランディングページ |
| /docs | サービスの使い方 |
| /docs/mcp | MCP接続方法 |
| /methodology | データ定義・計算方法・品質基準 |
| /terms | 利用規約 |
| /privacy | プライバシーポリシー |

### AI検索向けデータページ

| URL | 内容 |
|---|---|
| /stations | すべての観測所を1ページに表示する。検索や地域の絞り込みを使った場合も、条件に一致する全件を表示する。 |
| /stations/{id} | 最新の積雪深、公式1時間・24時間降雪量、[積雪深の3日前比・7日前比](data-methodology.md#観測所の積雪深変化量)、シーズン累積降雪量とその集計期間 |
| /stations/{id}/hourly | 各正時の積雪深と、その時刻までの[公式1時間降雪量](data-methodology.md#公式1時間降雪量)・24時間降雪量。`hours` は既定72時間、最大336時間 |
| /stations/{id}/daily | [日最深積雪と24時間降雪量の日最大値](data-methodology.md#日別履歴とシーズン累積降雪量)。`days` は既定7日、最大30日 |
| /regions | 地域一覧 |
| /regions/{id} | 地域別最新観測データ |
| /rankings | ランキング一覧 |
| /rankings/snowfall/{period} | 期間別降雪量ランキング |
| /rankings/snow-depth | 積雪深ランキング |
| /rankings/snow-depth-change/{period} | 積雪深変化量ランキング |
| /rankings/cumulative-snowfall | 累積降雪量ランキング |

日付ごとに大量のページを生成せず、最新データと直近の履歴を固定URLで提供する。

観測所の積雪深の比較表では、通常の観測は値と単位、欠測は「欠測」と表示する。欠測を使った変化量には「参考値」、注意が必要な観測値には品質の説明を添える。品質コードの番号は最新観測値の詳細と毎時履歴に掲載する。

観測所の最新値と毎時履歴では、公式1時間降雪量にアメダスの品質（AQC）、鮮度と出典を添える。取得・公開時刻はCSV由来の指標と異なる場合がある。最新値では各指標の観測時刻を示す。

### データページの共通掲載項目

- ページタイトル
- 観測所名または対象地域
- 観測所番号
- 所在地
- 緯度・経度
- 標高
- 観測時刻
- データ更新時刻
- 観測データ
- 計算データ
- データ品質
- データ鮮度
- データ出典
- データの定義
- Markdown版へのリンク
- 関連するデータページへのリンク

## AI Ready仕様

以下の仕様をすべて採用する。

| 仕様 | 目的 |
|---|---|
| Semantic HTML | AIによる情報の理解・抽出 |
| SSR / SSG | JavaScriptに依存しないデータ取得 |
| Markdown | AIによる効率的な解析 |
| Content Negotiation | 配信形式の切り替え |
| JSON-LD | データの意味・構造の明示 |
| llms.txt | AI向けのサイト案内 |
| sitemap.xml | 公開ページの発見 |
| robots.txt | クローラー制御 |
| MCP Server | AIによる直接的なデータ取得 |
| ChatGPT Plugin | ChatGPTとの統合 |

### Semantic HTML

- 適切な見出し構造を使用する。
- 観測データはHTMLテーブルとして提供する。
- 数値・単位・観測時刻・出典を明示する。
- HTMLの取得だけで主要な観測データを参照できるようにする。

### Markdown

通常URLに.mdを追加することでMarkdown版を取得できるようにする。

例：

- /stations/48141
- /stations/48141.md
- /stations/48141/hourly.md
- /regions/nagano.md
- /rankings/snowfall/24h.md

Content-Typeはtext/markdown; charset=utf-8とする。

HTMLとMarkdownは同じデータから生成する。

### Content Negotiation

| URL | Accept | レスポンス |
|---|---|---|
| 通常URL | 指定なし | HTML |
| 通常URL | text/html | HTML |
| 通常URL | text/markdown | Markdown |
| .md付きURL | 任意 | Markdown |

拡張子による明示的な指定を優先する。

Acceptヘッダーの優先度を適切に処理する。

Content Negotiationを適用するレスポンスにはVary: Acceptを設定し、HTMLとMarkdownのキャッシュを分離する。

### JSON-LD

Schema.orgに基づいてデータを構造化する。

利用候補：

- WebSite
- WebPage
- Dataset
- DataCatalog
- Place
- GeoCoordinates
- PropertyValue
- Organization

観測所、座標、標高、データセット、観測項目、単位、データソースなどを、適切なスキーマを使用して表現する。

### llms.txt

ルートディレクトリに配置する。

掲載内容：

- サービス概要
- データソース
- データ定義
- 主要データページ
- Markdown版の取得方法
- MCP接続方法
- データ保持期間
- 注意事項

変動する観測値は直接掲載しない。

## SEO / GEO仕様

### 目的

パウダースノーを探すユーザーの質問に対して、検索エンジンやAIが参照する情報源となることを目指す。

### 対象キーワード

日本語：

- パウダースノー
- パウダー情報
- パウダースキー
- 新雪情報
- 積雪情報
- 降雪量
- 降雪量ランキング
- バックカントリー
- スノーボード
- 最新降雪情報

英語：

- Powder Snow
- Powder Conditions
- Powder Skiing
- Powder Hunting
- Fresh Snow
- Snowfall Ranking
- Snow Depth
- Japan Snowfall
- Japan Powder Snow
- Backcountry Skiing

### 最適化方針

- 地域名・観測所名をページタイトルに含める。
- パウダーを探す用途をメタディスクリプションに記載する。
- 検索意図に対応する地域別・観測所別・ランキングページを提供する。
- AI検索クローラーのアクセスを許可する。
- OAI-SearchBotのアクセスを許可する。
- sitemap.xmlを提供する。
- robots.txtを提供する。
- 永続的なURLを使用する。
- 観測時刻・更新時刻・データ出典を明示する。
- 重複コンテンツを作成しない。
- 任意の検索条件によるページは原則としてインデックス対象外とする。
- キーワードの過剰な埋め込みは行わない。

Markdown、JSON-LD、llms.txtによって検索掲載や引用が保証されるわけではない。

[仕様一覧に戻る](product-spec.md#仕様一覧)
