"""Run with python -m unittest discover -s tests after building the site."""
import argparse
import datetime as dt
from html.parser import HTMLParser
import json
from pathlib import Path
import tempfile
import tomllib
import unittest
from unittest.mock import patch
from urllib.parse import unquote, urljoin, urlsplit
import xml.etree.ElementTree as ET

from PIL import Image

import build


CONFIG = tomllib.loads((build.ROOT / "site.toml").read_text(encoding="utf-8"))
NS = {"s": "http://www.sitemaps.org/schemas/sitemap/0.9",
      "i": "http://www.google.com/schemas/sitemap-image/1.1",
      "a": "http://www.w3.org/2005/Atom"}


class Page(HTMLParser):
    """Read the HTML a visitor receives before scripts run."""

    def __init__(self, path):
        super().__init__()
        self.tags = {}
        self.meta = {}
        self.urls = []
        self.schemas = []
        self.title = ""
        self.reading = None
        self.feed(path.read_text(encoding="utf-8"))
        self.close()

    def handle_starttag(self, tag, pairs):
        attrs = dict(pairs)
        self.tags.setdefault(tag, []).append(attrs)
        if tag == "meta":
            key = attrs.get("name") or attrs.get("property")
            if key:
                self.meta[key] = attrs["content"]
        if tag == "title" or (tag == "script" and attrs.get("type") == "application/ld+json"):
            self.reading = tag
        for key in ("href", "src"):
            if attrs.get(key):
                self.urls.append(attrs[key])
        if "srcset" in attrs:
            self.urls.extend(item.strip().split()[0] for item in attrs["srcset"].split(","))

    def handle_endtag(self, tag):
        if tag == self.reading:
            self.reading = None

    def handle_data(self, data):
        if self.reading == "script":
            self.schemas.append(json.loads(data))
        elif self.reading == "title":
            self.title += data

    def links(self, rel):
        return [a["href"] for a in self.tags.get("link", []) + self.tags.get("a", [])
                if a.get("rel") == rel]


class PublishedSite(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.site = build.Site(CONFIG, build.ROOT / "_site", "test")
        cls.pages = {}
        for file in cls.site.out.rglob("*.html"):
            path = file.relative_to(cls.site.out).as_posix().removesuffix("index.html")
            cls.pages[cls.site.url(path)] = Page(file)
        xml = ET.parse(cls.site.out / "sitemap.xml")
        cls.urls = {entry.findtext("s:loc", namespaces=NS): entry for entry in xml.findall("s:url", NS)}
        cls.articles = {url for url, page in cls.pages.items() if page.meta.get("og:type") == "article"}

    def test_canonical_metadata_and_indexing(self):
        self.assertIn(self.site.url(), self.urls)
        self.assertTrue(self.articles)
        self.assertEqual(set(self.urls), {u for u, p in self.pages.items() if "noindex" not in p.meta["robots"]})
        self.assertNotIn(self.site.url("404.html"), self.urls)
        self.assertEqual(len({p.title for p in self.pages.values()}), len(self.pages))
        for url, page in self.pages.items():
            with self.subTest(url=url):
                self.assertEqual(page.links("canonical"), [url])
                self.assertEqual(len(page.tags.get("h1", [])), 1)
                self.assertEqual(len(page.schemas), 1)
                self.assertTrue(page.title.strip())
                self.assertTrue(page.meta["description"].strip())
                self.assertEqual(page.meta["og:url"], url)
                self.assertTrue(page.meta["og:image"].startswith("https://"))
                for name in ("title", "description", "image", "image:alt"):
                    self.assertEqual(page.meta["og:" + name], page.meta["twitter:" + name])
                if url in self.urls:
                    self.assertEqual(page.schemas[0]["url"], url)

    def test_internal_links_and_assets(self):
        for url, page in self.pages.items():
            for link in page.urls:
                target = urlsplit(urljoin(url, link))
                address = target._replace(query="", fragment="").geturl()
                if not address.startswith(self.site.url()):
                    continue
                path = self.site.out / unquote(address.removeprefix(self.site.url()))
                with self.subTest(page=url, link=link):
                    self.assertTrue(path.is_file() or address in self.pages)
                    if target.fragment and address in self.pages:
                        ids = {a.get("id") for tags in self.pages[address].tags.values() for a in tags}
                        self.assertIn(unquote(target.fragment), ids)

    def test_reader_controls(self):
        for url in self.articles:
            with self.subTest(url=url):
                tags = self.pages[url].tags
                self.assertFalse(any("data-share" in b for b in tags["button"]))
                sliders = [i for i in tags["input"] if i.get("id") == "text-size"]
                self.assertEqual(len(sliders), 1)
                self.assertEqual([sliders[0][key] for key in ("type", "min", "value", "max", "step")],
                                 ["range", "16", "18", "20", "2"])
                self.assertTrue(any(label.get("for") == "text-size" for label in tags["label"]))

    def test_article_dates_language_author_and_covers(self):
        for url in self.articles:
            with self.subTest(url=url):
                page = self.pages[url]
                article = page.schemas[0]
                self.assertEqual(article["@type"], "BlogPosting")
                self.assertEqual(article["mainEntityOfPage"], url)
                self.assertEqual(article["inLanguage"], page.tags["html"][0]["lang"])
                self.assertEqual(page.links("author"), [article["author"]["url"]])
                self.assertLessEqual(article["datePublished"], article["dateModified"])
                self.assertEqual(article["dateModified"], self.urls[url].findtext("s:lastmod", namespaces=NS))
                cover = next((i for i in page.tags.get("img", []) if i.get("class") == "page-cover"), None)
                image = self.urls[url].findtext("i:image/i:loc", namespaces=NS)
                if not cover:
                    self.assertNotIn("image", article)
                    self.assertIsNone(image)
                    continue
                self.assertTrue(cover["alt"])
                self.assertEqual(urljoin(url, cover["src"]), article["image"])
                self.assertEqual(page.meta["og:image"], article["image"])
                if article["image"].startswith(self.site.origin + "/"):
                    self.assertEqual(image, article["image"])
                if image and image.startswith(self.site.url()):
                    with Image.open(self.site.out / unquote(image.removeprefix(self.site.url()))) as file:
                        self.assertEqual(file.size, tuple(int(page.meta["og:image:" + dim]) for dim in ("width", "height")))

    def test_feed_and_static_article_discovery(self):
        feed = ET.parse(self.site.out / "feed.xml")
        entries = feed.findall("a:entry", NS)
        self.assertEqual(len(entries), min(len(self.articles), CONFIG["feed_size"]))
        for entry in entries:
            self.assertIn(entry.findtext("a:id", namespaces=NS), self.articles)
        linked = set()
        url = self.site.url()
        visited = set()
        while url:
            self.assertNotIn(url, visited)
            visited.add(url)
            page = self.pages[url]
            linked.update(urljoin(url, a["href"]) for a in page.tags["a"] if a.get("href"))
            url = next((urljoin(url, href) for href in page.links("next")), None)
        self.assertFalse(self.articles - linked)


class Generator(unittest.TestCase):
    def test_same_day_order_uses_first_commit_even_after_edits(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            content = root / "content"
            site = build.Site(CONFIG, root / "site", "test")
            for slug, day in [("older", 26), ("pr3-call", 27), ("neu", 27), ("draft-preview", 27)]:
                build.write(content / f"{slug}.md", f"---\ntitle: {slug}\ndate: 2026-12-{day}\n---\nBody")
            with patch.object(build, "ROOT", root), patch("build.subprocess.run") as git:
                git.return_value.stdout = (
                    "\0" "2026-12-28T10:00:00+04:00\n\ncontent/pr3-call.md\ncontent/older.md\n"
                    "\0" "2026-12-27T08:23:13+00:00\n\ncontent/neu.md\n"
                    "\0" "2026-12-27T09:05:50+04:00\n\ncontent/pr3-call.md\n"
                )
                notes = build.load_notes(site, content, root / "cache", False)
                self.assertEqual([n.slug for n in reversed(notes)], ["draft-preview", "neu", "pr3-call", "older"])
                self.assertEqual(notes[1].updated, dt.date(2026, 12, 28))
                self.assertIsNone(notes[0].updated)
                self.assertIsNone(notes[2].updated)

                git.side_effect = FileNotFoundError
                notes = build.load_notes(site, content, root / "cache", False)
                self.assertEqual([n.slug for n in notes], ["older", "draft-preview", "neu", "pr3-call"])

    def test_static_archive_and_tag_pages(self):
        with tempfile.TemporaryDirectory() as directory:
            site = build.Site({**CONFIG, "chunk_size": 2}, Path(directory), "test")
            notes = [build.Note("test", str(i), f"Note {i}", dt.date(2026, 1, i), ["rust"],
                                "Summary", "en", id=i-1) for i in range(1, 6)]
            tags = [{"name": "rust", "count": 5, "label": "Rust"}]
            build.build_index(site, notes, tags)
            build.build_collections(site, notes, tags)
            for prefix in ("", "tags/rust/"):
                first, second, third = [Page(site.out / prefix / path / "index.html")
                                        for path in ("", "page/2", "page/3")]
                self.assertEqual(first.links("next"), [site.href(prefix + "page/2/")])
                self.assertEqual(second.links("prev"), [site.href(prefix)])
                self.assertEqual(second.links("next"), [site.href(prefix + "page/3/")])
                self.assertEqual(third.links("next"), [])
                self.assertEqual(third.links("canonical"), [site.url(prefix + "page/3/")])
                self.assertIn(site.href("1/"), third.urls)

    def test_remote_png_and_root_relative_cover(self):
        site = build.Site(CONFIG, Path("."), "test")
        note = build.Note("demo.md", "demo", "Demo", dt.date.today(), [], "Summary", "en")
        note.image = "/assets/example.png"
        self.assertEqual(site.cover_url(note), site.origin + note.image)
        note.cover = build.Cover("https://example.org/demo", [], 400, 300, ["webp", "png"])
        cover = site.cover(note, "page-cover", "100vw")
        self.assertIn('<img class="page-cover" src="https://example.org/demo.png"', cover)

    def test_output_guard_and_failed_rebuild(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "site"
            content = root / "content"
            content.mkdir()
            build.write(out / "index.html", "unchanged")
            for unsafe in (root, out, content, content / "nested", build.ROOT):
                with self.assertRaises(build.BuildError):
                    build.check_output(unsafe, content)
            for name in (".nojekyll", "data/manifest.json", "data/scene.bin"):
                build.write(out / name, "")
            with patch("build.build_site", side_effect=build.BuildError("failed")) as render:
                with self.assertRaises(build.BuildError):
                    build.command_build(argparse.Namespace(out=out, content=content))
                render.assert_called_once()
            self.assertEqual((out / "index.html").read_text(), "unchanged")
