# 配当アラート

お気に入り銘柄の **配当利回り・株価が目標に届いたら、スマホ・PCに通知** するWebアプリです。
増配・減配や決算発表日も通知します。**サーバー代は0円**、アカウント登録なしで誰でも使えます。

## 仕組み（すべて無料枠で動きます）

| 役割 | 使うサービス |
|---|---|
| 画面（Webサイト） | GitHub Pages |
| ウォッチリストの保存 | Supabase（無料プラン） |
| 平日10時・12時・15時ごろの株価チェックと通知の送信 | GitHub Actions |
| 株価・配当のデータ | Yahoo Finance |

## できること

- 銘柄コード（例: `7203`）を入れるだけでウォッチリストに登録（米国株は `AAPL` など）
- 「利回り○%以上」「株価○円以下／以上」になったら通知
- 増配・減配、決算発表日（決まったとき・当日）も通知
- 平日 10時・12時・15時ごろの自動チェックに加えて、「今すぐ更新」ボタンでいつでもチェック
- 条件を **満たした回に1回だけ** 通知。条件から外れて、また満たせば再び通知
- 使う人ごとに別々のウォッチリスト（他の人からは見えません）

---

## はじめての設定（30分ほど）

### 1. Supabase（データの保存先）を用意する

1. https://supabase.com で無料アカウントを作り、**New project** を作ります（Region は `Northeast Asia (Tokyo)`）。
2. 左のメニューの **SQL Editor** を開き、このリポジトリの [`supabase/schema.sql`](supabase/schema.sql) の中身をすべて貼り付けて **Run** を押します。
3. **Authentication → Sign In / Providers** で、**Allow anonymous sign-ins** をオンにして保存します。
4. **Project Settings → API**（または **API Keys**）から、次の3つを控えます。
   - Project URL（`https://xxxx.supabase.co`）
   - `anon` `public` キー（または Publishable key）… 公開してよいキー
   - `service_role` キー（または Secret key）… **人に見せてはいけないキー**

### 2. GitHub Pages（画面）をオンにする

1. このリポジトリの **Settings → Pages** を開き、Source を **GitHub Actions** にします。
2. **Actions** タブ →「画面を公開」→ **Run workflow** を押します。
3. 数分後、`https://<ユーザー名>.github.io/DividendNotice/` で画面が開けます。

### 3. 通知用の鍵を作る

1. `https://<ユーザー名>.github.io/DividendNotice/keys.html` を開き、「鍵を作る」を押します。
2. 表示された **公開鍵** と **秘密鍵** を控えます（鍵は端末の中で作られ、どこにも送信されません）。

### 4. GitHub に秘密の値を登録する

**Settings → Secrets and variables → Actions → New repository secret** で、次の5つを登録します。

| Name | 値 |
|---|---|
| `SUPABASE_URL` | 手順1の Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | 手順1の service_role キー |
| `VAPID_PUBLIC_KEY` | 手順3の公開鍵 |
| `VAPID_PRIVATE_KEY` | 手順3の秘密鍵 |
| `VAPID_SUBJECT` | `mailto:` に続けて運営者の連絡先メールアドレス（例: `mailto:you@example.com`） |

### 5. 画面の設定ファイルを書き換える

[`public/config.js`](public/config.js) を GitHub 上で開き、鉛筆マーク（Edit）から3か所を埋めて **Commit changes** を押します。
数分で画面に反映されます。

```js
window.APP_CONFIG = {
  supabaseUrl: 'https://xxxx.supabase.co',
  supabaseAnonKey: 'anon public キー',
  vapidPublicKey: '手順3の公開鍵',
};
```

### 6. 動作確認

1. 画面を開き、「通知をオンにする」を押して許可します。
2. 銘柄を1つ追加します（すぐ通知を試したいときは、目標利回りを `0.1` のように低くします）。
3. **Actions** タブ →「株価チェック」→ **Run workflow** を押します。
4. 1〜2分で通知が届き、画面に株価と利回りが表示されれば完了です。

### 7.（任意）「今すぐ更新」ボタンを使えるようにする

1. **GitHub でトークンを作る**: Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token
   - Repository access: **Only select repositories** → このリポジトリだけ
   - Permissions → Repository permissions → **Actions: Read and write**
2. **Supabase で SQL を実行**: [`supabase/schema.sql`](supabase/schema.sql) の最後にある `app_state` の部分を SQL Editor で実行します。
3. **Supabase に関数を登録**: Edge Functions → Deploy a new function → Via Editor。名前を `check-now` にし、[`supabase/functions/check-now/index.ts`](supabase/functions/check-now/index.ts) の中身を貼り付けて Deploy します。
4. 関数の設定で **Verify JWT（JWT の検証）をオフ** にします（ログインの確認は関数の中で行います）。
5. **Edge Functions → Secrets** に、Name `GH_TOKEN`、Value に手順1のトークンを登録します。

ボタンは全員合わせて **10分に1回** まで押せます。押してから1〜2分で、画面の株価が新しくなります。

### 8. 定期チェックを確実に動かす（Supabase Cron）

GitHub の予約実行は、混雑時に遅れたり飛ばされたりします。Supabase の Cron から毎日決まった時刻に GitHub へ実行を依頼すると確実です。
1. Supabase の **Integrations → Vault → Add new secret** で、Name `gh_token`、Secret に手順7の GitHub トークンを登録します。
2. [`supabase/cron.sql`](supabase/cron.sql) の中身を SQL Editor で実行します。
3. 試しに `select public.dispatch_stock_check();` を実行すると、すぐにチェックが始まります。

アプリのウォッチリストの上に「前回のチェック 12/1 9:53（自動）・正常」と表示されます。予定の時刻を過ぎても動いていないときは ⚠ で知らせます。

---

## 使い方

- **PC・Android**: 画面を開いて「通知をオンにする」を押すだけです。
- **iPhone / iPad（iOS 16.4以降）**: Safari で開き、共有ボタン →「ホーム画面に追加」を選びます。ホーム画面のアイコンから開いて「通知をオンにする」を押します。
- ウォッチリストは、**その端末のブラウザ** に結びついています。ブラウザのデータを消したり別の端末で開いたりすると、別の人として扱われます。

## 無料枠について・注意

- **GitHub Actions**: 公開リポジトリなら無料です。予約実行は混雑時に数分〜30分ほど遅れることがあります。
  リポジトリに **60日間更新がない** と、予約実行が自動で止まります。GitHub からメールが届くので、Actions タブで再開してください。
- **Supabase**: 無料プランは、**1週間使われない** とプロジェクトが一時停止します（平日に毎日チェックが動いていれば止まりません）。
- **株価データ**: Yahoo Finance の非公式な仕組みを使っています。仕様変更で取れなくなることがあります。予想配当が取れない銘柄は、過去1年の実績配当で利回りを計算します。会社予想を使いたいときは「年間配当（手入力）」に入れてください。
- 投資判断はご自身の責任でお願いします。

## 開発者向け

```
public/                画面（GitHub Pages で公開。PWA と Service Worker で通知を受信）
public/keys.html       通知用の鍵（VAPID）を作るページ
scripts/check.mjs      株価チェックと通知の送信（GitHub Actions から実行）
src/checker.js         通知条件の判定（利回り・株価・増減配・決算）
src/provider.js        株価・配当の取得（Yahoo Finance / デモ）
supabase/schema.sql    テーブルと権限（行レベルセキュリティ）
supabase/functions/check-now/  「今すぐ更新」ボタン用の Edge Function
.github/workflows/     check.yml（平日 9:53・14:53 JST）、pages.yml（画面の公開）
```

```bash
npm install
npm test                                   # 判定ロジックのテスト
PROVIDER=mock SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... npm run check   # デモデータでチェックを実行
npm run serve                              # 画面を http://localhost:5173 で確認
```
