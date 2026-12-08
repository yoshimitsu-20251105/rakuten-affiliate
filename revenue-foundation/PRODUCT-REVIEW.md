# 商品公開前レビュー

対象商品を1件ずつ選び、既存の単品テンプレートとQuality Gateを使って、レビューHTML、証拠登録用の候補本文、診断、SNS原稿をローカルに生成する。出力はGit作業領域外の既存ディレクトリへ保存する。購入、公開、SNS投稿、実験開始の操作は含まない。

```sh
node revenue-foundation/product-review-cli.js /private/product.json /private/reviews initial
node revenue-foundation/product-review-cli.js /private/product.json /private/reviews live-look --live
node revenue-foundation/product-review-cli.js /private/product.json /private/reviews evidence-look --verified-register /reviewer/register.json
```

同じ出力IDは上書きしない。標準出力は `HOLD` または `READY_FOR_APPROVAL` のみ。`HOLD` でもファイルを正常に作成した場合の終了コードは0。入力エラー時は固定コードを標準エラーへ返す。判定は `review.json` を確認する。実行時刻以外の固定時点で試験するときは、オフライン実行で `--as-of 2026-12-07T19:50:00+09:00` を使用する。

## 入力と出力

| 入力 | 内容 |
|---|---|
| `schemaVersion` | `1` |
| `itemCode`, `merchantUrl`, `targetUrl`, `shop` | 楽天の店舗付き商品コード、通常の商品URL、サイト内の対象記事URL、店舗名。APIの商品コードは販売URLの末尾から推定しない |
| `rankingGenreId`, `quantity` | 任意。楽天ジャンル指定と表示対象の数量 |
| `editorial` | 既存単品テンプレートのタイトル、商品名、要約、特徴、対象読者、比較・注意、確認日、出典リンク、関連する既存ページ、任意の公式動画リンク。CTAと金額の欄は実行時に生成する。画像を指定する場合は、利用条件を照合した素材とその根拠を入力 |
| `price` | 任意のオフライン価格観測。`itemPrice` は `{ "yen": 5400, "tax": "INCLUDED" }` 形式。`observedAt` と `validUntil` をタイムゾーン付きで指定。同じ商品の保存済み観測だけを指定 |
| `affiliateUrl` | 任意の管理画面で発行した正式リンク。構成を手加工せず、PCとモバイルの遷移先を対象商品と照合。提供形式が機械照合できない場合は公開判定を保留し、通常商品URLでレビュー |

`review.html` は noindex と nofollow があり、同一商品の販売可否と掲載価格を確認できた場合に、取得から24時間未満かつ販売期間内の価格を確認時刻付きで表示する。商品の価格帯、販売終了、期間のタイムゾーン不明、ライブ取得失敗の場合は価格表示を保留する。送料や年末加算、在庫・着日・総額は注文画面で確認する。価格に依存する販促文言は本文に入力しない。将来の失効や取得障害が静的配信へ残らないよう、`approval-candidate.txt` と `sns-review.txt` は期限付き価格を持たない。広告は冒頭で明示する。

`approval-candidate.txt` は候補本文のバイトをレビュー担当者が確認し、証拠と同じSHA-256に結び付けるためのテキスト。公開ファイルは生成しない。既存URL、インデックス許可、自己canonical、サイトマップ、既存の内部出入口、広告の開示と sponsored、広告先を静的に照合する。公開後のHTTPヘッダーや配信内容は、別途承認された読み取り手順で確認する。既存の日次Workflowと公開用設定はそのまま使用する。

## 証拠登録

別管理のレジスターを `--verified-register` で指定する。`{schemaVersion:1,targetUrl,itemCode,targetHash,observations:[...]}` を使う。`observations` は [従来のQuality Gate仕様](README.md#quality-gate) に従う。同一ハッシュに限り行を機械で結び付ける。確認した比較表から点数を得る場合は `comparison` に `id`、`sourceRef`、`observedAt`、`evidenceType: "FACT"`、`isSynthetic: false`、`pageQuote`、`products` を指定する。`products` は `[{itemCode,itemUrl,criteria:{加工方法:"…",重量表示:"…"}},...]` の形式。対象商品を含む別商品と、両方で確認できる比較軸だけを数える。

`review.json` に外部証拠の照合状態、採点、公開検査、残件を出力する。候補の本文値・APIカタログから信頼済み観測は作らない。HTMLが変わったときは同じ引用が残っていても旧証拠を転用しない。Quality Gateは80点、4つのHard Gateのまま。正式広告リンクの確認が同じ候補に結び付いた場合にだけ公開承認へ回す。

## 楽天APIの設定

1. 楽天ウェブサービスのアプリ管理画面で既存アプリを開く。登録済みのサイトと、実行元からの利用条件を確認する。コードは公開サイトのOriginとRefererを送る。利用可能な登録済みアプリを優先する。 [楽天ウェブサービス](https://webservice.rakuten.co.jp/)
2. 承認済みの実行環境へ、既存アプリIDを `RAKUTEN_APP_ID`、そのアクセスキーを `RAKUTEN_SECRET` として設定する。初回は `RAKUTEN_AFFILIATE_ID` なしで商品検索だけを確認できる。広告リンクの候補を読む場合は承認後に同じ環境へアフィリエイトIDを設定する。値はチャット、Git、コマンド行の履歴や公開ログへ貼らない。
3. GitHub上の既存登録を確認する場合は、リポジトリの **Settings → Secrets and variables → Actions → Secrets** を開き、該当する名前だけを確認する。GitHub Actions Secretsは設定したWorkflow内で明示的に渡したときに利用できる。現在の商品レビューCLIは手動実行用。 [GitHub Actions設定](https://github.com/yoshimitsu-20251105/rakuten-affiliate/settings/secrets/actions)
4. 対象商品の通常URL・店舗付き商品コードを入力し、`rankingGenreId` を省いた状態で `--live` を指定する。既存のGit管理外ディレクトリに出力する。商品検索の成否は `review.json` の `catalogStatus`（`OBSERVED` または `UNKNOWN`）と `catalogReason` で確認する。認証が未設定なら `AUTH_MISSING`、401/403なら `AUTH_REJECTED`。広告リンクの照合失敗は `catalog.affiliateReasonCode` に記録し、商品情報の取得結果とは分ける。

### API応答の扱い

| 項目 | 扱い |
|---|---|
| 認証 | 商品検索 `20260701` とランキング `20220601` は固定されたHTTPSエンドポイントと既存のHTTP再試行を使用する。アクセスキーは `accessKey` ヘッダーで送る。認証値や応答本文は診断に出力しない |
| 商品の照合 | `availability=0` で全商品の検索対象を指定し、応答の `availability=0` は販売不可とする。アフィリエイトIDなしの取得結果から通常URLを確認する。ID付きで `itemUrl` が `affiliateUrl` と同じ場合も、商品コード、店舗、通常URL、広告の到達先を照合する。別商品のリンクや不明なリンクは保留する |
| バリエーション・価格 | 掲載額 `listedPrice` と、`priceBaseField` および `itemPriceMin1/2/3`・`itemPriceMax1/2/3` の対応を保存する。数値型と10進整数文字列に対応する。範囲、SKU選択後の金額、税・送料が不明な金額は確定価格として使わない |
| 販売期間 | 期間は `saleWindow` に保存する。タイムゾーンが付かない値は現地の表記のみ保持し、時刻の解釈が確認できるまで価格を保留する。販売期間の日時から早割・クーポン条件を推定しない |
| ランキング | レスポンスの `lastBuildDate` は `ranking.sourceUpdatedAt`、実行側の取得時刻は `ranking.observedAt`。値が欠けた場合や不正な場合は該当時刻を `null` とし、順位を観測できない場合は `UNKNOWN` |
| 素材・成果 | 明示JAN・型番、画像URL、広告リンク、カタログ料率は候補として扱う。実適用料率と画像の利用許諾、配送先別在庫、配達枠、支払総額は別途確認する。設定した値を含むリンクや原稿は保存前に拒否し、必要に応じてアフィリエイト管理画面で発行した確認済みリンクをレビューへ入力する |

APIは商品カタログの観測を提供する。検索意図、独自分析、主張の根拠、実際の広告到達先は独立照合し、同じHTMLハッシュで登録する。 [楽天商品検索](https://webservice.rakuten.co.jp/documentation/ichiba-item-search) · [楽天ランキング](https://webservice.rakuten.co.jp/documentation/ichiba-item-ranking) · [楽天のリンク作成](https://affiliate.rakuten.co.jp/guides/link/)
