# ポチフル（試作）

ポチシリーズ全24サイト＋ネタフル英語版の一覧ページ兼、新着ダッシュボード。https://pochi.netaful.jp/ で公開中（GitHub Pages・静的サイト、`docs/` を配信）。

## 構成
- `data/sites.json` … 掲載サイト（key・name・url・group・description・color）。表示順はこの並び。`"series": false` のサイト（ネタフル英語版）は一覧に出すが、「ポチシリーズ全N」の数と JSON-LD には入れない。
- `build.py` … sites.json を検証（必須キー・URL が `https://*.netaful.jp/`・key の形。不正ならメッセージを出して止まる）したうえで `docs/` を書き出す（標準ライブラリのみ）。
- `make_icons.py` … ポチフル自身のアイコン・OGP を `docs/static/assets/` に書き出す（pochi-branding の関数を流用、ヘッドレスChrome使用）。
- `static/style.css` … ソース。build.py が `docs/static/style.css` にコピー。
- `docs/` … 公開物（`CNAME` あり）。`docs/static/icons/<key>.png` は pochi-branding/build/<key>/logo.png のコピー。
- `static/dashboard.js` … ダッシュボードのソース。build.py が `docs/static/dashboard.js` にコピー。
- `feed-spec.md` … 各ポチの `/feed.json` の仕様。
- `test_build.py`・`test_dashboard.py` … unittest。

## ビルド
    python3 build.py
    python3 -m unittest -q
    python3 -m http.server -d docs   # 確認用

## サイトを足すとき
1. pochi-branding の sites.py に追加して、そのサイトのアイコンを作る（build/<key>/logo.png ができていること）。
2. `data/sites.json` に1行足す（group は既存4グループのどれか。新グループは出現順に並ぶ）。
3. `python3 build.py`。タイトル下の「全N」は件数から自動、`make_icons.py` の TAGLINE（OGP画像の文言）には件数を入れていない。`test_build.py` と `test_dashboard.py` の件数を直す。README の件数も更新する。
   pochi-branding にアイコンが無いサイトは、`sites.json` に `"icon": "<~/Documents/Claude/Code からの相対パス>.png"` を書くとそのPNGを使う（build.py の SITE_ROOT 基準）。

## 注意
- ポチフルのアイコンは、ポチ各サイトの色を円グラフ状に並べた「P」ボタン（2026-11-20 案C）。色の並びは `make_icons.py` の PIE。ページのアクセントは濃い青灰 `#37474F`（`static/style.css` の `--accent`）。変えたら make_icons.py → build.py を再実行。
- アクセス解析は設定済み（GA4、ID は `build.py` の `GA4_ID`）。
- GitHub Pages で公開済み（https://pochi.netaful.jp/）。マージ後に Pages へ反映される。
- ホームの「ダッシュボード」タブ（JS 有効時のみ表示）は、各ポチの `/feed.json`（`build.py` の `FEEDS`）とネタフル本体の WordPress REST を、ブラウザから読んで新着を並べる。2026-12-05 に、全件失敗時の表示と再読み込み、表示件数の上限、未来日の除外（上限）、リンク先ホストの許可リストを足した。ソースは `static/dashboard.js`。
- JSON-LD は `<` を `\u003c` にして埋め込む。404.html は noindex なので canonical を出さない。
