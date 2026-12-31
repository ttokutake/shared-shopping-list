# 買い物リストの Access 照合

[読み取り専用の監査](../../.github/workflows/access-audit.yml) は所有者の手動実行と毎日7時37分ごろ（日本時間）に、保護された最新の main だけを検査する。Git SHA-256 の HEAD、ワークフロー、現在の main が一致する初回試行に限る。PR では合成データだけで検証し、CI 成功後も実環境には接続しない。main への push では [CI](../../.github/workflows/ci.yml) が配信前に実環境を監査し、失敗した場合は配信しない。

## 照合範囲

- [Worker のメタデータ](https://developers.cloudflare.com/api/workers/methods/get/) から本番ホストと ID を確認し、プレビュー公開を拒否する。
- [Access アプリ一覧](https://developers.cloudflare.com/api/zero-trust/access/applications/methods/list/) の可視範囲は自アプリ1件を想定し、[詳細](https://developers.cloudflare.com/api/zero-trust/access/applications/methods/get/) と突き合わせる。Worker 宛先はその1件だけ、ログイン方法は固定の Google だけ、自動転送が有効、ポリシーは指定 ID の1件だけで優先順位1とする。紐付けに再利用不可や Allow 以外が明示されていれば停止する。
- 照合した本番ホストのルートへ認証情報なしで GET し、Access ログインへの転送を確認する。追跡はしない。この検査だけで全経路やログイン後の認可は証明できない。
- アプリが返すポリシーの条件、メール、利用数や利用先は判定に使わない。固定後はポリシー API にアクセスしない。他アプリの取得は常に行わない。メール Secret は監査に渡さず、Worker 本体の専用 AUD と許可メール2名の照合を維持する。Access 側のルール変更は検出できない。
- 現行の個別 Read のまま開始する。将来 Policy Read を外す場合、個別 App Read で紐付け ID が引き続き見えることを確認する。ID 欠落時には停止する。

## 初回の照合

[チラシの参照版](https://github.com/ttokutake/supermarket-flyers/tree/15f5617395b35f017621e24f0a9398b827156e0e/infra/access) から Google セレクターと同じ workers.dev サブドメインを利用した。共通ポリシー ID は同版の宣言に含まれない。アプリの期限もチラシの値から推測しない。

trust.json の policyTag と appPin が両方 null のときだけ、アプリ一覧と詳細で一致した唯一の ID で[ポリシーを1件取得](https://developers.cloudflare.com/api/zero-trust/access/policies/methods/get/)する。返却された ID と名称 The Tokutakes を照合し、所有アカウントや UID が明示された場合の矛盾も拒否する。応答にルールが含まれても条件や利用数は検査せず、利用先は取得しない。取得失敗、識別子の矛盾、片方だけの固定では候補も出さない。候補の SHA-256 とアプリ期限の秒数だけを返して REVIEW_REQUIRED で終了する。ID、AUD、本文、秘密値は出力しない。以下は JSON.stringify の UTF-8 に対する SHA-256 の入力である。

- policyTag は `["access-policy-v1", account, policyId]`
- appPin は `["shopping-app-v1", account, [host, name, appId, workerId, sessionDuration], aud]`

初回の出力だけでは承認しない。レビュー担当は対象を1件に絞った既存のトークン設定の証拠、過去の監査、今回の main と実行元、名前と ID の照合結果、アプリ期限を確認する。過去の監査には ID の照合値が残っておらず、当時と現在の ID の同一性を直接証明するものではない。トークンの差し替えや権限変更の疑いがあれば固定を保留し、所有者画面で対象を再確認する。本人による転記は不要。生の ID や AUD を記録せず、レビュー後の2つの照合値だけを通常 PR で固定する。更新時に自動追従しない。両方が一致した場合だけ OWN_BINDING_OK とする。

## 配信前の照合

[同じ CI 実行内](../../.github/workflows/ci.yml) で main の push に対して独立して照合し、失敗したら配信を止める。未固定時の探索は手動に限定する。別実行の成功や PR の成果物は使わない。

アプリ詳細の AUD を appPin と照合した後、AUD の SHA-256 と、実行 ID・コミット・アカウント・成果物・AUD ハッシュをまとめた SHA-256 だけをジョブ出力にする。これらは取り違え防止の照合値で、署名ではない。信頼の根拠は保護された main のコードと同じ実行のジョブ依存関係にある。生の AUD は渡さない。Access の照合と配信は別 API のため、その間の設定変更を原子的には防げない。配信中は設定を変えない。

## オフライン検証

```sh
node --permission --allow-fs-read="$PWD/infra/access" infra/access/bootstrap.test.mjs
```
