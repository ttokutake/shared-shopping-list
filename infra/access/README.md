# 初回配信前の Access 照合

この手動ワークフローの用途は構成の読み取りと証拠の照合に限る。配信、通知、権限変更、Secret 登録、実サイトへのリクエストは行わない。初期状態の `trust.json` では実行が成功することはない。未知の設定を初回観測だけで信用しないため、候補の取得に成功しても要確認として終了する。

## 入口と信頼境界

- ローカルの合成試験はリポジトリのルートで Node 26 を使い、ネットワーク権限なしで実行する。

  ```sh
  node --permission --allow-fs-read="$PWD/infra/access" --allow-fs-read="$PWD/server/allowlist.ts" infra/access/bootstrap.test.mjs
  ```

- 将来の実行は別途承認後に GitHub Actions の「Read-only Access bootstrap」で main を選び、初回の手動実行だけを許す。実行者と起動者は両方ともリポジトリ所有者 ttokutake に限定する。入力欄は設けない。再試行は新規実行とする。PR、フォーク、別ブランチ、デバッグ、保護なし、古いリビジョンでは停止する。保護された main 専用の `cloudflare-read` に限定し、GitHub 権限は contents read。Cloudflare の認証情報とメールは最終ステップのみ。固定した checkout と setup-node を使い、依存取得、アプリのビルド、キャッシュ、成果物、外部の PR コードの実行は行わない。
- `github.ref_protected` は保護ルールの中身を証明しない。実行前に、main のレビューと必須チェック、環境の対象ブランチ、信頼できる書き手、デバッグ無効を別途確認する。リポジトリ Secret は Environment のブランチ制限を自動継承しない。内部ブランチでのワークフロー変更権限も要確認。保護や必須チェックを解除しない。
- 買い物リストの Git は SHA-256。実チェックアウトの形式と HEAD、workflow SHA、イベント SHA、GitHub の現在の main の64桁が一致する必要がある。チラシ側の Git SHA-1 は40桁のまま別に検査する。どちらでも通す共通の正規表現は使わない。照合用 SHA-256 は Git の形式とは独立。
- `CLOUDFLARE_ACCOUNT_ID` は API パス用の非秘密の既存変数で、Actions のステップ環境表示に現れ得る。`CLOUDFLARE_READ_TOKEN` は環境 Secret、`ACCESS_ALLOWED_EMAILS_JSON` は既存リポジトリ Secret。アプリの `server/allowlist.ts` で正規化した異なる2件をメモリ内で比較する。シェル引数、エラー本文、詳細ログ、ファイル、artifact、ジョブ出力に秘密やメールを渡さない。API の応答本体、実名、個別 ID、AUD もプログラムから出力しない。

## 最小範囲の照会案

接続先を `https://api.cloudflare.com/client/v4/accounts/{account_id}/` に固定する。すべて GET。リダイレクトを禁止し、各12秒、2 MiB、各一覧50件×最大5ページに制限する。

| パス                                                                                                                                                                                                       | 目的と想定する読み取り範囲                                                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| [workers/workers/shared-shopping-list](https://developers.cloudflare.com/api/workers/methods/get/)                                                                                                         | 名前で自分の Worker だけを指定する。Individual Workers Metadata Read-Only で ID、名前、本番 URL、有効状態、プレビュー無効を確認する。      |
| [access/apps](https://developers.cloudflare.com/api/zero-trust/access/applications/methods/list/) と [access/apps/{id}](https://developers.cloudflare.com/api/zero-trust/access/applications/methods/get/) | Access: Apps Read を対象2件に限定する案。一覧の Worker ID から発見し、詳細の aud と照合する。一覧への aud の掲載は必須にしない。           |
| [access/policies/{id}](https://developers.cloudflare.com/api/zero-trust/access/policies/methods/get/)                                                                                                      | 共通1件の Access: Policies Read を想定する。公式の個別 GET の掲載は Access: Apps and Policies Read。分離した権限の組合せで通るかは未確認。 |
| [access/policies/{id}/usage](https://developers.cloudflare.com/api/zero-trust/access/policies/usage/methods/get/)                                                                                          | ポリシーと利用アプリ双方の読み取りが必要。同一アカウントの閲覧可能分を全ページ確認し、他アカウント分も検査する。                           |

[権限一覧](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)に権限名があっても、指定したリソースに限定できることや一覧取得の成功は未確認。401/403 は該当する段階の `*_DENIED`、404 は `*_NOT_FOUND` で止める。トークン失効、対象外、権限不足をコードだけで断定しない。通信失敗、情報不足、不明な認可項目、ページ欠落も停止する。全アカウント権限、変更権限、他 Worker の内容、IdP 一覧、ユーザー一覧、ログ、Secrets の読み取りに自動で広げない。

## 合否と証拠

[チラシの確認済みコード](https://github.com/ttokutake/supermarket-flyers/tree/15f5617395b35f017621e24f0a9398b827156e0e/infra/access) の検査と宣言を再利用した。既知の値はチラシのホストのダイジェスト、アカウントに結び付いた Google セレクター、チラシ168時間、共通ポリシー730時間、優先順位1。IdP の種類は既存の宣言への一致で判定し、現行プロバイダー自体の再監査は含めない。

- 買い物リストの Worker 本番ホストから同一サブドメインのチラシのホストを導出し、既知のハッシュに照合する。各アプリの Worker 宛先は1件限定。一覧と詳細、利用先の名前と ID が対応し、両アプリの名前、ID、Worker、AUD はそれぞれ別であること。両方で同一の Google IdP だけを許可し自動転送する。買い物側の期限は初期値を推測せず、正の明示値を最大744時間まで観測し、独立確認後は表記まで固定する。
- 共通の再利用可能な Allow ポリシーは `The Tokutakes` だけ。両アプリで同一 ID に限定する。明示された所有元・解決先は同一アカウント限定。Google の login_method のみ必須、除外なし、許可メールは2件だけで順不同、別名展開なし。追加ポリシーやバイパスは拒否する。
- `app_count === 2`、使用先の正確な2組、逆参照、`cross_account=[]` のすべてが必要。公式の usage は閲覧可能な対象だけを返す。限定トークンでも app_count が不可視の対象を含む総数であるという根拠が取れなければ、所有者側の独立した全利用先証拠が必要。根拠のない状態では固定値を承認せず、将来の継続監査でも毎回この証拠を要求する。
- `Shopping audience readable` はポリシー確認前でも当該 Worker の詳細から AUD を読めたことだけを示す。両方の AUD は64桁の小文字16進数を要求する。不明な形式は停止する。`POLICY_COUNT` などによる停止時には配信に利用できない。
- チラシの応答にホストがないときは `FLYERS_HOST_UNPROVEN` で停止する。チラシ側で独立に確認したメタデータから `["flyers-host-v1", account, host, workerId]` の JSON.stringify の UTF-8 SHA-256 を求め、別途レビューした場合に限り `flyersWorkerProof` に固定できる。これは既知の紐付けの記録で、現在の状態を示すにはチラシ側の新鮮な照合も必要。
- `PAIR_REVIEW_REQUIRED` は構造検査を通過した候補。比較用のダイジェストだけを返す。各アプリについて `[host, name, appId, workerId, duration]` を買い物、チラシの順に並べた配列を evidence とし、`["pair-v1", account, evidence, policyId, policyDuration, googleId, [shoppingAud, flyersAud]]` の同方式のダイジェストを使う。メール・トークンは含めない。独立した信頼済みの構成取得元で同じ計算を行い、意図した各名前、期限、ホスト、ID、利用範囲を確認するまで `approvedPair` は null。初回ログの値をそのまま採用しない。固定後の差異は `PAIR_MISMATCH`、一致時だけ `PAIR_CONFIRMED` で終了コード0。API の読み取りは非原子的なので、配信直前にも再検証する。

## チラシ側の移行順と将来の配信案

1. 現行チラシは app_count が1、usage も自分だけで、他アプリから共通ポリシーへの参照を拒否する。既に2件なら現行監査は失敗する。まだ1件ならこの試作が停止する。現在の実際の件数は未確認。
2. 両方で配信を止めた状態で証拠を集め、現行の必須検査を残したまま、別の読み取り専用検査で厳密な2件の宣言を検証する。移行前に両方のコードと切替手順をレビューし、切替時は対象を固定して両側で再検証する。1件と2件のどちらでも許す恒久的な緩和は行わない。旧検査が必須で切替自体を阻む場合、変更を止め、既知の1件状態に安全に戻せるかを所有者に別途確認する。保護の解除や管理者による迂回は行わない。
3. 将来の配信は別設計・別承認。信頼済み main の同一実行で verify と CodeQL の成功を確認し、配信直前に読み取りジョブで再照合する。今回の手動監査の結果を配信用に流用しない。照合成功時に限り、公開識別子として扱えることが確認できた買い物側 AUD だけを専用の needs 出力で同一実行の main 限定 cloudflare-production に渡す案とする。ログや成果物に出さず、空値、形式不正、固定した AUD ダイジェストとの不一致、main 更新なら停止。読み取りトークンは引き渡さない。
4. 配信側は既存のリポジトリ Secret を直接読み直して同じ2件チェックを行う。読み取り後の Secret 変更も考慮し、同じ実行での一貫性が担保できない場合は再照合する。専用ランナーの作業ツリー外で権限0700の一時ディレクトリと0600の排他的な JSON ファイルを作り、文字列の ACCESS_AUD と ACCESS_ALLOWED_EMAILS_JSON だけを [Wrangler の --secrets-file](https://developers.cloudflare.com/workers/configuration/secrets/) に渡す案。引数への値展開、ログ、artifact、キャッシュを禁止し、失敗・終了時にも削除する。未指定の既存 Secret は維持する。手入力や二重登録は不要。[Worker の Access](https://developers.cloudflare.com/workers/configuration/cloudflare-access/) の AUD と毎回照合する。今回のコードに配信処理は含まない。
