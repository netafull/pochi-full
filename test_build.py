import json
import re
import unittest
from pathlib import Path

import build

DOCS = Path(__file__).parent / "docs"
GROUPS = ["旅・おでかけ", "セール・買い物", "食べ物・新発売", "マンガ", "読みもの"]


class BuildTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        build.main()
        cls.sites = build.load_sites()
        cls.html = (DOCS / "index.html").read_text(encoding="utf-8")

    def test_count(self):
        self.assertEqual(len(self.sites), 25)
        self.assertEqual(len({s["key"] for s in self.sites}), 25)

    def test_english_edition_is_listed_but_not_counted(self):
        # ネタフル英語版はポチではない: 一覧には出すが、件数・ItemList・新着には入れない（オーナー決定 2026-12-31）
        self.assertEqual([s["key"] for s in self.sites if s not in build.series(self.sites)], ["netafull-en"])
        self.assertIn("ポチシリーズ全24サイト", self.html)
        self.assertNotIn("全25サイト", self.html)
        self.assertIn("ポチシリーズ全24サイト", (DOCS / "404.html").read_text(encoding="utf-8"))
        links = self.html.split('<div id="view-dash"')
        self.assertIn("https://en.netaful.jp/", links[0])
        self.assertNotIn("//en.netaful.jp", links[1])

    def test_group_order(self):
        self.assertEqual([g for g, _ in build.groups(self.sites)], GROUPS)

    def test_urls(self):
        for s in self.sites:
            self.assertRegex(s["url"], r"^https://[a-z0-9]+\.netaful\.jp/$")

    def test_icons(self):
        for s in self.sites:
            self.assertTrue((DOCS / f"static/icons/{s['key']}.png").is_file(), s["key"])
        for f in ("logo.png", "favicon.png", "favicon.ico", "apple-touch-icon.png", "ogp.jpg"):
            self.assertTrue((DOCS / "static/assets" / f).is_file(), f)

    def test_index(self):
        for s in self.sites:
            self.assertIn(f'href="{s["url"]}"', self.html)
        self.assertEqual(len(re.findall(r'<li class="pf-card"><a href="https://', self.html)), 25)
        self.assertEqual(self.html.count("<h1"), 1)
        self.assertIn('<link rel="canonical" href="https://pochi.netaful.jp/">', self.html)

    def _display(self):
        return [s for _, items in build.groups(self.sites) for s in items]

    def _cards(self):
        return re.findall(r'<li class="pf-card">.*?</li>', self.html, re.S)

    def test_cards_follow_display_order_with_tilt_cycle(self):
        cards = self._cards()
        self.assertEqual(len(cards), 25)
        for c, s in zip(cards, self._display()):
            self.assertIn(f'href="{s["url"]}"', c)
        self.assertIn('href="https://michinoeki.netaful.jp/"', cards[0])
        self.assertIn('href="https://news.netaful.jp/"', cards[-2])
        self.assertIn('href="https://en.netaful.jp/"', cards[-1])
        tilts = [re.search(r"--tilt:([^;\"]+)", c).group(1) for c in cards]
        cycle = ["-5deg", "4deg", "-3deg"]
        self.assertEqual(tilts, [cycle[i % 3] for i in range(25)])
        self.assertEqual(tilts[:4], ["-5deg", "4deg", "-3deg", "-5deg"])

    def test_no_coupon_remains(self):
        for c in self._cards():
            for word in ("No.", "pf-stub", "pf-host", "pf-no", "dashed", "aria-hidden"):
                self.assertNotIn(word, c)
            self.assertIn('alt=""', c)
        css = (Path(__file__).parent / "static/style.css").read_text(encoding="utf-8")
        for rule in re.findall(r"\.pf-[a-z]*[^{]*\{[^}]*\}", css):
            if ".pf-card" in rule or ".pf-stub" in rule or ".pf-no" in rule or ".pf-host" in rule:
                for word in ("dashed", "dotted", "color-mix", "pf-stub", "pf-host", "pf-no", "border-left"):
                    self.assertNotIn(word, rule)
        self.assertNotIn("pf-stub", css)

    def test_dashboard_markup_unchanged(self):
        self.assertIn('<ul class="dash-list" id="dash-list"></ul>', self.html)
        self.assertEqual(self.html.count('class="pf-chip"'), 19)
        self.assertIn('<h2 class="dash-h">ポチフルディスカバー</h2>', self.html)

    def test_jsonld(self):
        blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', self.html, re.S)
        data = [json.loads(b) for b in blocks]
        self.assertEqual({d["@type"] for d in data}, {"WebSite", "ItemList"})
        items = next(d for d in data if d["@type"] == "ItemList")["itemListElement"]
        self.assertEqual(len(items), 24)
        self.assertTrue(all(i["url"] and i["name"] for i in items))

    def test_jsonld_has_no_raw_lt(self):
        # </script> での早期終了を防ぐため、JSON-LD の中に生の "<" を出さない
        out = build.ld_json({"name": "</script><b>"})
        self.assertNotIn("<", out)
        self.assertEqual(json.loads(out)["name"], "</script><b>")
        for b in re.findall(r'<script type="application/ld\+json">(.*?)</script>', self.html, re.S):
            self.assertNotIn("<", b)

    def test_404_has_no_canonical(self):
        html404 = (DOCS / "404.html").read_text(encoding="utf-8")
        self.assertIn('<meta name="robots" content="noindex">', html404)
        self.assertNotIn('rel="canonical"', html404)


class ValidateSitesTest(unittest.TestCase):
    def good(self):
        return {"key": "a", "name": "A", "url": "https://a.netaful.jp/", "group": "g",
                "description": "d", "color": "#000000"}

    def test_valid(self):
        build.validate_sites([self.good(), {**self.good(), "key": "b", "url": "https://netaful.jp/"}])

    def test_invalid_stops(self):
        bad = [
            [],
            [{k: v for k, v in self.good().items() if k != "color"}],
            [{**self.good(), "name": ""}],
            [{**self.good(), "url": "https://example.com/"}],
            [{**self.good(), "url": "http://a.netaful.jp/"}],
            [{**self.good(), "url": "https://a.netaful.jp.evil.com/"}],
            [{**self.good(), "key": "A b"}],
            [self.good(), self.good()],
            [{**self.good(), "series": "false"}],
        ]
        for sites in bad:
            with self.assertRaises(SystemExit, msg=str(sites)) as cm:
                build.validate_sites(sites)
            self.assertIn("sites.json", str(cm.exception.code))


if __name__ == "__main__":
    unittest.main()
