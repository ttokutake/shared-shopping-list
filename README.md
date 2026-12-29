# 共有買い物リスト / Shared Shopping List

2人で品名・任意のメッセージ・期限を共有する1画面のアプリです。購入済みの品物は購入時刻から7日間（168時間）残り、その間は購入を取り消せます。

[使い方と仕様](docs/spec.md) · [データ設計と削除時期](docs/data.md) · [アーキテクチャと本番設定](docs/design.md)

## 開発

Node.js 26 と pnpm 12.31.0 を使います。Linux で Chromium と WebKit を検証します。

```sh
pnpm install --frozen-lockfile
pnpm dev --host 127.0.0.1 --port 3000 --strictPort
```

[ローカル画面](http://localhost:3000/) は起動時にビルドします。変更後は再起動してください。開発用の合成ユーザーと .wrangler/local の SQLite を使います。Cloudflare の資格情報は不要です。

初回は端末のブラウザごとに表示名を入力します。サイトデータを消した場合も再入力が必要です。右上の「変更」で改名しても、以前に追加した品目にはそのときの名前が残ります。

旧版を更新するときはサーバーを停止して `.wrangler/local` 全体を別の場所にバックアップし、同じ作業ディレクトリで再起動してください。開いていた古いタブを再読み込みし、一覧の件数と購入状態を確認します。旧プロフィールの表示名は移行時に品目に転記します。移行後の DB をそのまま旧版で開かないでください。

## 検証

```sh
pnpm exec playwright install chromium webkit
pnpm check
pnpm test
pnpm build
pnpm test:e2e
sha256sum -c bundle.sha256
```

表示名を空のブラウザで検証するため、E2E は開発データから切り離し、Chromium はポート 4297、WebKit は 4298 を使います。ローカルの検証コマンドでは配信しません。ホストのライブラリが不足する環境では、CI と同様にブラウザー用の OS 依存も必要です。


## 本番

[配信と設定の手順](docs/design.md#本番への配信) · [Access の検査範囲](infra/access/README.md)

保護された main へのマージで CI が始まります。検証、CodeQL、自アプリの Access 照合が成功すると、同じ実行で検証した Worker を直接配信します。PR からは配信しません。
