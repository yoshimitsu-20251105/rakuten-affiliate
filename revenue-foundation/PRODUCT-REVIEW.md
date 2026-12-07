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

`review.html` は noindex と nofollow があり、価格の観測が有効なら確認時刻付きで商品価格のみ表示する。API価格は同じ販売商品の24時間未満の観測。明示的にライブ取得を指定して失敗すれば、手動価格へ戻さない。送料や年末加算、在庫・着日・総額は注文画面で確認する。価格に依存する販促文言は本文に入力しない。将来の失効や取得障害が静的配信へ残らないよう、`approval-candidate.txt` と `sns-review.txt` は期限付き価格を持たない。広告は冒頭で明示する。

`approval-candidate.txt` は候補本文のバイトをレビュー担当者が確認し、証拠と同じSHA-256に結び付けるためのテキスト。公開ファイルは生成しない。既存URL、インデックス許可、自己canonical、サイトマップ、既存の内部出入口、広告の開示と sponsored、広告先を静的に照合する。公開後のHTTPヘッダーや配信内容は、別途承認された読み取り手順で確認する。既存の日次Workflowと公開用設定はそのまま使用する。

## 証拠登録

別管理のレジスターを `--verified-register` で指定する。`{schemaVersion:1,targetUrl,itemCode,targetHash,observations:[...]}` を使う。`observations` は [従来のQuality Gate仕様](README.md#quality-gate) に従う。同一ハッシュに限り行を機械で結び付ける。確認した比較表から点数を得る場合は `comparison` に `id`、`sourceRef`、`observedAt`、`evidenceType: "FACT"`、`isSynthetic: false`、`pageQuote`、`products` を指定する。`products` は `[{itemCode,itemUrl,criteria:{加工方法:"…",重量表示:"…"}},...]` の形式。対象商品を含む別商品と、両方で確認できる比較軸だけを数える。

`review.json` に外部証拠の照合状態、採点、公開検査、残件を出力する。候補の本文値・APIカタログから信頼済み観測は作らない。HTMLが変わったときは同じ引用が残っていても旧証拠を転用しない。Quality Gateは80点、4つのHard Gateのまま。正式広告リンクの確認が同じ候補に結び付いた場合にだけ公開承認へ回す。

## 楽天APIの設定

楽天ウェブサービスの登録済みアプリのIDとアクセスキーを、実行する端末の環境変数 `RAKUTEN_APP_ID` と `RAKUTEN_SECRET` に設定する。正式成果リンクの候補を求める場合は、同じ実行環境に `RAKUTEN_AFFILIATE_ID` を追加する。認証値はファイルや出力に含めない。承認済みの媒体・Originを確認してから `--live` で1件を読む。

商品検索 `20260701` とランキング `20220601` は既存のHTTP再試行を使用する。商品名、商品コード、明示されるJAN・型番、価格・税区分、カタログの販売可否、画像候補、広告リンク候補、商品別料率候補、順位、確認時刻を正規化する。欠測は `UNKNOWN` または `null`。媒体・アカウントの実適用料率、画像の利用許諾、配送先別在庫、配達枠、支払総額は別の確認が必要。正式リンク・素材は楽天の提供条件に従う。 [楽天商品検索](https://webservice.rakuten.co.jp/documentation/ichiba-item-search) · [楽天ランキング](https://webservice.rakuten.co.jp/documentation/ichiba-item-ranking) · [楽天のリンク作成](https://affiliate.rakuten.co.jp/guides/link/)
