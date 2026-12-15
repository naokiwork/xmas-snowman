# ⛄ 雪だるまころがし

雪原で雪玉をドラッグしてころがし、雪を集めて大きくして、体と頭を重ねて飾りつける Web アプリです。

## あそびかた

1. 雪玉をドラッグしてころがす。通ったところの雪がくっついて大きくなる（通ったあとは地面が見える）
2. 体ができたら「これで決定！」、つぎは頭
3. 頭が空から落ちてきて、ぽよんと乗る。タップするとゆらゆら
4. 目・鼻・口・帽子・マフラー・うで・ボタン・ほっぺを選んで飾りつけ（🎲 おまかせ もあり）
5. 名前をつけて画像を保存、またはシェア

## しくみ

- HTML / CSS / JavaScript だけ（Canvas で描画、Web Audio で効果音）。サーバー処理なし
- `public/` を Cloudflare Workers の静的アセットとして配信（`wrangler.jsonc`）
- `tools/og.html` … リンクプレビュー画像 `public/og.png` の元

## ローカルで動かす

```bash
npx wrangler dev
```

## デプロイ

Cloudflare ダッシュボード → Workers & Pages → Create → Import a repository でこのリポジトリを選んでデプロイ。
以後 `main` への push で自動デプロイされます。
