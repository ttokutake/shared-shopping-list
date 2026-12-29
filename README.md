# 共有買い物リスト / Shared Shopping List

2人で品名・任意のメッセージ・期限を共有する1画面のアプリです。購入済みの品物は購入時刻から7日間（168時間）残り、その間は購入を取り消せます。[仕様](docs/spec.md) と [設計・本番設定](docs/design.md) を参照してください。

## 開発

Node.js 26 と pnpm 12.31.0 を使います。Linux で Chromium と WebKit を検証します。

```sh
pnpm install --frozen-lockfile
pnpm dev --host 127.0.0.1 --port 3000 --strictPort
```

[ローカル画面](http://localhost:3000/) は起動時にビルドします。変更後は再起動してください。開発用の合成ユーザーと .wrangler/local の SQLite を使います。Cloudflare の資格情報は不要です。

初回は表示名を登録します。後から画面上部の「変更」で改名できます。開発版を更新するときはサーバーを停止して `.wrangler/local` 全体をバックアップし、同じ作業ディレクトリで再起動してください。旧版の品目は追加者に「（旧）」を添えて表示します。

## 検証

```sh
pnpm exec playwright install chromium webkit
pnpm check
pnpm test
pnpm build
pnpm test:e2e
sha256sum -c bundle.sha256
```

初回登録をそれぞれ空の DB で検証するため、E2E は開発データから切り離し、Chromium はポート 4297、WebKit は 4298 を使います。配信処理はありません。ホストのライブラリが不足する環境では、CI と同様にブラウザー用の OS 依存も必要です。
