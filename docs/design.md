# 設計・運用

## 認証と同期

[Worker 単位の Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) は WebSocket 非対応で、Static Assets の内部ルーターも ctx.access を引き継がない。Vite 出力を Worker に埋め込み、全経路で HTTPS、Access の aud、getIdentity() のメールと2名の許可リストを確認する。受信した認証ヘッダーは直接使わない。端末には永続保存せず、非表示時に一覧を消して通信を止める。

表示時と更新時は即座に同期。変化がなければ 10、20、40、60 秒と間隔を延ばす。2台が常に10秒間隔で表示しても定期取得は1日17,280回。追加操作、再表示、他アプリ分も含めて [Workers](https://developers.cloudflare.com/workers/platform/limits/) と [SQLite DO](https://developers.cloudflare.com/durable-objects/platform/pricing/) の Free 枠を確認する。上限時の有料移行は行わない。

## データ

LIST の household 1個を共有する。購入時刻からサーバー時刻で7日間（168時間）経過した行を読取対象から外し、画面も直近の期限で描画し直す。最古の購入の削除時刻・次の通知送信・端末登録の有効期限のうち、最も早い時刻に [Alarm](https://developers.cloudflare.com/durable-objects/api/alarms/) を設定し、期限到達分をまとめて削除して次を予約する。旧版の Alarm が早く動いても保存済み購入時刻から再計算し、7日経過前の行は残す。削除済みの行は復元しない。遅延時は次回アクセスでも掃除する。削除は SQL の行が対象で、事業者の復旧用履歴を消す操作ではない。

期限なしは API と SQLite の両方で `null` とする。初版の `due TEXT` はそのまま使える。旧形式で `due` に NOT NULL 制約がある場合だけ、起動時のトランザクション内で items を作り直す。追加順を表す rowid、購入時刻、操作バージョンを含む全列をコピーし、再送判定用の additions は変更しない。

既存の items に message 列がなければ、空文字を既定値として追加する。旧クライアントではメッセージの省略を受け付ける。表示は textContent を使い、通知には含めない。

追加 ID の再送期限は10分。削除後も再送可能な間は品名を含まない識別子を残し、期限後の書き込みや Alarm で回収する。購入・取消・削除は行バージョンを条件にする。復旧時はクラス名とオブジェクト名を維持し、データを初期化しない。

## ホーム画面と通知

チラシと同様に、認証情報付きでマニフェストを取得し、起動先を `/` に固定する。オフライン用のキャッシュは作らない。Service Worker は通知とクリックを扱い、表示中の画面には再取得の合図だけを送る。起動時・復帰時・定期取得は従来どおり。通知から開いた場合も一覧は毎回認証を通す。

- [iOS・iPadOS 16.4 以降](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) は Safari の共有メニューでホーム画面に追加し、そこから開く。Android・PC の対応ブラウザではインストールは任意。通知の許可はボタンを押した時だけ求める。
- 購読は認証済みアカウントごとに5件まで。端末ごとに有効化し、端末を譲る前に解除する。ログアウトだけでは自動解除されない。登録は最終確認から最長90日で失効する。機種変更や購読の失効後は新しい端末で再設定する。
- SQLite の devices に購読情報と正規化した認証メールのハッシュを保存する。購読URLや鍵は機密情報。レスポンス・ログ・通知には出さない。Apple、FCM、Mozilla の明示した HTTPS 経路以外は拒否し、リダイレクトは禁止する。未対応のサービスは通常の同期を利用する。
- 変更が成立したときだけ、相手の有効な端末ごとに同じトランザクションで deliveries を記録する。取消・自動削除は対象外。通知には品名や人名を載せない。購読解除・期限切れ・404・410 で関連分を削除する。最大100件、5分で失効し、Alarm ごとに最大4件処理する。通信失敗・408・429・5xx は5秒、30秒、120秒後の最大3回再試行。受信側は同じイベントの通知タグを再利用する。配信・順序・重複排除は保証されない。
- [web-push 4.0.0](https://github.com/web-push-libs/web-push) の generateRequestDetails で [RFC 8291](https://datatracker.ietf.org/doc/html/rfc8291) の暗号化と [RFC 8292](https://datatracker.ietf.org/doc/html/rfc8292) の署名を行う。送信は DO の Alarm から Workers fetch を使い、リダイレクトを拒否し、4秒で打ち切る。[2026-08-04 以降の互換日付](https://developers.cloudflare.com/changelog/post/2026-08-04-nodejs-compat-default/) で Node 互換が有効になる。
- 本番設定時は Worker の Secret に VAPID_PRIVATE_KEY、VAPID_PUBLIC_KEY、VAPID_SUBJECT を設定する。鍵は P-256 の秘密鍵32バイトと非圧縮公開鍵65バイトをパディングなしの base64url で表す。連絡先はプッシュ事業者に渡るので通知専用の mailto アドレスを選ぶ。ブラウザには公開鍵のみ渡す。設定がない場合や鍵の不一致時はボタンを出さず購読登録を拒否する。鍵の切り替え前に旧購読を解除し、切り替え後に各端末で登録し直す。
- 初回利用時は実機でホーム画面からの再ログイン・購読・受信・解除を確認する。送信先やヘッダー、本文を含む通信ログを有効にしない。

## 初回公開前の作業

1. GitHub で初回 main とブランチ保護を準備。verify、CodeQL の両言語を必須化し、Dependency Review が使えることを確認する。Renovate の対象指定と自動マージ許可は別設定。利用できない有料機能は有効化しない。
2. Cloudflare Free の専用 Worker に、まず全拒否の入口だけを準備する。workers.dev に Worker 単位の Access を設定。Google のログインだけを使い、Allow は個別の2アドレスのみ。Bypass、別ルート、Preview URL、Workers Builds を無効にする。
3. Worker の Variables and Secrets で ACCESS_AUD に当該アプリの Audience、HOUSEHOLD に次の形の JSON を Secret として保存する。実値を Git、ログ、チャットに残さない。

```json
[
  { "email": "a@example.invalid", "name": "あおい" },
  { "email": "b@example.invalid", "name": "はる" }
]
```

4. 本番配信を追加する前に、信頼済み main から Access を読み取り専用で監査する仕組みを用意し、PR・日次・配信前に照合する。監査用と対象 Worker 配信用の最小権限トークンを分離する。保護された main の最新 SHA のみを一度だけ配信し、検証済み bundle/worker.js と wrangler.jsonc の SHA-256 を確認。Wrangler の再バンドルを避け、初回 v1 の SQLite マイグレーションを適用する。
5. 未認証と許可外の HTML・JS・CSS・API 拒否、両アカウントの同期、セッション切れと再ログイン、iPhone の復帰、Alarm を本番入口で検証する。異常時は入口を閉じ、データを保持して検証済みの互換 Worker に戻す。

## テストの境界

- `pnpm test` は Node の SQLite で JST、168時間直前と到達時、再送と競合を検証する。
- `pnpm build` は Vite 出力を埋め込み、Wrangler の dry-run で bundle/worker.js を作る。配信コードに開発用ログインは含めない。
- `pnpm test:e2e` の前半は Miniflare の Access シミュレーションを使い、生成した Worker を直接起動する。合成データの購入時刻を期限直前に移し、実際の Alarm が対象行を削除するまで API にアクセスせず SQLite を観察する。別の検査で workerd を再起動し、2人目が同じ一覧を取得できることを確認する。
- 後半の Playwright はループバック専用の入口で2人を切り替える。認証切れと画面内の時刻境界は模擬応答を使う。Cloudflare の実セッションと実機 Safari は本番確認の対象。
- 通知テストは合成した鍵と購読のみを使う。workerd の署名・暗号化を通した後、送信先への通信を模擬し、別実装の受信側で署名・クレーム・復号した操作内容を確認する。プッシュサービスや実端末には送信しない。
