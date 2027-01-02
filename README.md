# Shopping Hub

「買い物リスト」で2人の買い物を共有し、「チラシ」で浦和の5店舗のチラシを表示し、サンドラッグ浦和店は公式ページで確認できます。購入済みの品物は購入時刻から7日間（168時間）残り、その間は購入を取り消せます。

[使い方と仕様](docs/spec.md) · [データ設計と削除時期](docs/data.md) · [アーキテクチャと本番設定](docs/design.md)

## 開発

Node.js は [.node-version](.node-version)、pnpm は [package.json](package.json) の `packageManager` で指定したバージョンを使います。依存パッケージの解決済みバージョンは [pnpm-lock.yaml](pnpm-lock.yaml) で確認できます。[CI](.github/workflows/ci.yml) では Linux で Chromium と WebKit を検証します。

```sh
pnpm install --frozen-lockfile
pnpm dev --host 127.0.0.1 --port 3000 --strictPort
```

[ローカル画面](http://localhost:3000/) は起動時にビルドします。変更後は再起動してください。開発用の合成ユーザーと .wrangler/local の SQLite を使います。Cloudflare の資格情報は不要です。「チラシ」を開くと公式サイトに接続するので、外部通信なしの確認には下記のサンプルか自動テストを使います。

初回は端末のブラウザごとに表示名を入力します。サイトデータを消した場合も再入力が必要です。右上の「名前変更」で改名しても、以前に追加した品目にはそのときの名前が残ります。

旧版を更新するときはサーバーを停止して `.wrangler/local` 全体を別の場所にバックアップし、同じ作業ディレクトリで再起動してください。開いていた古いタブを再読み込みし、一覧の件数と購入状態を確認します。旧プロフィールの表示名は移行時に品目に転記します。移行後の DB をそのまま旧版で開かないでください。

### サンプルで画面を確認する

```sh
pnpm build
pnpm dev:seed
```

表示された `http://127.0.0.1:ポート番号/` を開き、初回は架空の表示名を入力します。ビルド済みなら、次回からは `pnpm dev:seed` だけで起動できます。コードを変更したら再ビルドしてください。

[初期データ](scripts/seed.mjs) は「あおい」と「はる」が追加した4件です。起動時の日本時間で、期限が昨日の牛乳、今日の卵、いつでもよい食パン、購入済みのりんごを表示します。

起動ごとに新しい一時DBと空きポートを使います。再読み込みでは編集を保ち、Ctrl+C で終了すると一覧の編集は破棄されます。表示名はブラウザ側に残ります。通常開発の `.wrangler/local` は使いません。URL・ポート・保存先の指定はできず、外部通信と通知は無効です。チラシの外部リンクは開かないでください。

初期データの検査はビルド後に `node --test scripts/seed.test.mjs` で実行できます。

## 検証

```sh
pnpm exec playwright install chromium webkit
pnpm check
pnpm test
pnpm build
pnpm test:e2e
sha256sum -c bundle.sha256
```

`pnpm check:files` は Git の追跡対象を調べます。新しいファイルは `git add` してから確認してください。

表示名を空のブラウザで検証するため、E2E は開発データから切り離し、Chromium はポート 4297、WebKit は 4298 を使います。ローカルの検証コマンドでは配信しません。ホストのライブラリが不足する環境では、CI と同様にブラウザー用の OS 依存も必要です。

## 本番

[配信と設定の手順](docs/design.md#本番への配信) · [Access の検査範囲](infra/access/README.md)

保護された main へのマージで CI が始まります。検証、CodeQL、自アプリの Access 照合が成功すると、同じ実行で検証した Worker を直接配信します。PR からは配信しません。
