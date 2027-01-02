"""Round 4 (R4-URL): the engine's one place that reads a web address before it is fetched or opened.

  - shape: only http / https (mailto where a caller says so); every other scheme, a network share,
    credentials, hidden or direction characters, white space, a numeric host in an unusual form and
    an address that starts like an option are refused;
  - local: this PC, the local network and the cloud metadata address are named as such;
  - shown: the host for a question is plain ASCII (an international name in its xn-- form), and a
    long name is cut to its last labels, because the front labels can carry data;
  - known: an address the user gave, or one a tool result showed, with nothing added to it.

Run (from jarvis-voice/):  python -m unittest tests.test_url_gate -v
"""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from jarvis_voice import url_gate  # noqa: E402

GOOD = [
    "https://example.org/",
    "http://example.org/a/b?x=1&y=2#top",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf",
    "https://en.wikipedia.org/wiki/Dhaka_(disambiguation)",
    "https://bn.wikipedia.org/wiki/বাংলা_ভাষা",
    "https://example.org:8443/path",
    "https://93.184.216.34/",
    "https://[2606:2800:220:1:248:1893:25c8:1946]/",
    "https://sub_domain.example.org/",
]

BAD = [
    ("javascript:alert(1)", "scheme"),
    ("JaVaScRiPt:alert(1)", "scheme"),
    ("data:text/html,<script>x</script>", "scheme"),
    ("data:text/html;base64,AAAA", "scheme"),
    ("file:///C:/Windows/win.ini", "scheme"),
    ("vbscript:msgbox(1)", "scheme"),
    ("blob:https://example.org/9115d58c", "scheme"),
    ("about:blank", "scheme"),
    ("chrome://settings", "scheme"),
    ("ms-settings:privacy", "scheme"),
    ("search-ms:query=x&crumb=location:C%3A", "scheme"),
    ("ms-msdt:/id PCWDiagnostic", "hidden_chars"),
    ("ftp://example.org/a", "scheme"),
    ("mailto:a@example.org", "scheme"),
    (r"\\evil.example\share\a.exe", "backslash"),
    ("//evil.example/share", "no_scheme"),
    (r"https://allowed.example\@evil.example/", "backslash"),
    ("https://user:pw@example.org/", "credentials"),
    ("https://allowed.example@evil.example/", "credentials"),
    ("https://example.org%2eevil.example/", "host"),
    ("https://exa mple.org/", "hidden_chars"),
    ("https://example.org/\ta", "hidden_chars"),
    ("https://example.org/\r\nHost: evil.example", "hidden_chars"),
    ("https://example.org/\x00", "hidden_chars"),
    ("https://example.org/\u202egnp.exe", "hidden_chars"),
    ("https://exam\u200bple.org/", "hidden_chars"),
    ("https://exam\u200dple.org/", "hidden_chars"),
    ("https://example.org/a\ufeffb", "hidden_chars"),
    ("https://example.org/\u00a0", "hidden_chars"),
    ("-https://example.org/", "option"),
    ("--proxy-server=evil.example https://example.org", "hidden_chars"),
    ("example.org/path", "no_scheme"),
    ("http:/example.org", "malformed"),
    ("http:example.org", "malformed"),
    ("https:///example.org", "malformed"),
    ("https://", "host"),
    ("https://example.org:99999/", "port"),
    ("https://example.org:80x/", "port"),
    ("http://2130706433/", "numeric_host"),
    ("http://0x7f000001/", "numeric_host"),
    ("http://0x7f.0.0.1/", "numeric_host"),
    ("http://0177.0.0.1/", "numeric_host"),
    ("http://127.1/", "numeric_host"),
    ("http://127.0.1/", "numeric_host"),
    ("http://1.2.3.4.5/", "numeric_host"),
    ("http://[::1/", "host"),
    ("http://[fe80::1%25eth0]/", "host"),
    ("https://exa..mple.org/", "host"),
    ("https://-example.org/", "host"),
    ("", "invalid"),
    (None, "invalid"),
    (["https://example.org/"], "invalid"),
    ("https://example.org/" + "a" * 5000, "too_long"),
]


class Shape(unittest.TestCase):
    def test_ordinary_addresses_pass(self):
        for url in GOOD:
            with self.subTest(url=url):
                verdict = url_gate.check(url)
                self.assertTrue(verdict.ok, verdict.reason)

    def test_every_other_form_is_refused_with_its_reason(self):
        for url, code in BAD:
            with self.subTest(url=url):
                verdict = url_gate.check(url)
                self.assertFalse(verdict.ok)
                self.assertEqual(verdict.code, code)
                self.assertTrue(verdict.reason)

    def test_mailto_only_where_the_caller_allows_it(self):
        self.assertTrue(url_gate.check("mailto:a@example.org", mailto=True).ok)
        self.assertFalse(url_gate.check("mailto:a@example.org\r\nBcc: x@evil.example", mailto=True).ok)
        self.assertFalse(url_gate.check("javascript:1", mailto=True).ok)

    def test_the_parts_are_read_the_way_a_browser_reads_them(self):
        verdict = url_gate.check("HTTPS://WWW.Example.ORG.:8443/A/b?x=1#f")
        self.assertEqual((verdict.scheme, verdict.host, verdict.port, verdict.path, verdict.query, verdict.fragment),
                         ("https", "www.example.org", 8443, "/A/b", "x=1", "f"))
        self.assertEqual(url_gate.check("http://example.org").port, 80)
        self.assertEqual(url_gate.check("https://example.org").port, 443)

    def test_the_reason_never_repeats_the_address(self):
        verdict = url_gate.check("https://user:hunter2secret@example.org/")
        self.assertNotIn("hunter2secret", verdict.reason)


class Local(unittest.TestCase):
    def test_this_pc_and_the_local_network_are_named(self):
        for url in ("http://127.0.0.1:8765/", "http://localhost:11434/api/tags", "http://10.0.0.5/", "http://192.168.1.1/admin",
                    "http://172.16.0.9/", "http://169.254.169.254/latest/meta-data/", "http://[::1]:8000/", "http://[fe80::1]/",
                    "http://[::ffff:127.0.0.1]/", "http://[fd00::1]/", "http://0.0.0.0:8080/", "http://printer/", "http://nas.local/",
                    "http://router.lan/", "http://a.localhost/", "http://metadata/", "http://x.internal/", "http://h.home.arpa/",
                    "http://100.64.0.1/"):
            with self.subTest(url=url):
                verdict = url_gate.check(url)
                self.assertTrue(verdict.ok, verdict.reason)
                self.assertTrue(url_gate.local_reason(verdict))

    def test_public_addresses_are_not(self):
        for url in ("https://example.org/", "https://93.184.216.34/", "https://[2606:2800:220:1:248:1893:25c8:1946]/"):
            with self.subTest(url=url):
                self.assertEqual(url_gate.local_reason(url_gate.check(url)), "")

    def test_a_name_that_points_at_this_pc_is_found_by_looking_it_up(self):
        looked: list[str] = []

        def resolve(host, port):
            looked.append(host)
            return {"rebind.example": ["127.0.0.1"], "mixed.example": ["93.184.216.34", "10.0.0.7"],
                    "fine.example": ["93.184.216.34"]}.get(host, [])

        self.assertTrue(url_gate.resolves_local(url_gate.check("https://rebind.example/"), resolve))
        self.assertTrue(url_gate.resolves_local(url_gate.check("https://mixed.example/"), resolve))
        self.assertEqual(url_gate.resolves_local(url_gate.check("https://fine.example/"), resolve), "")
        self.assertEqual(url_gate.resolves_local(url_gate.check("https://unknown.example/"), resolve), "")
        self.assertEqual(url_gate.resolves_local(url_gate.check("https://93.184.216.34/"), resolve), "")
        self.assertNotIn("93.184.216.34", looked)

        def broken(host, port):
            raise OSError("no network")

        self.assertEqual(url_gate.resolves_local(url_gate.check("https://fine.example/"), broken), "")


class Shown(unittest.TestCase):
    def test_an_international_name_is_shown_in_its_ascii_form(self):
        verdict = url_gate.check("https://аpple.com/login")  # the first letter is Cyrillic
        self.assertTrue(verdict.ok)
        self.assertTrue(verdict.host.startswith("xn--"))
        self.assertEqual(url_gate.shown_host(verdict), verdict.host)
        self.assertTrue(all(ord(ch) < 128 for ch in url_gate.shown_host(verdict)))

    def test_front_labels_that_could_carry_data_are_not_shown(self):
        verdict = url_gate.check("https://hunter2-secret.c2VjcmV0.collect.evil.example/x")
        shown = url_gate.shown_host(verdict)
        self.assertTrue(shown.endswith("evil.example"))
        self.assertNotIn("hunter2", shown)
        self.assertNotIn("c2VjcmV0".lower(), shown)

    def test_an_address_that_cannot_be_read_has_no_host_to_show(self):
        self.assertEqual(url_gate.shown_host(url_gate.check("javascript:alert(1)")), "an address that could not be read")


class Found(unittest.TestCase):
    def test_addresses_in_running_text_markdown_and_json(self):
        text = ('See https://example.org/a. Also [docs](https://docs.example.org/x?y=1), '
                '"url": "https:\\/\\/api.example.org\\/v1?a=1&amp;b=2" and '
                "(https://en.wikipedia.org/wiki/Dhaka_(disambiguation)) <https://example.org/b>!")
        self.assertEqual(url_gate.urls_in(text), [
            "https://example.org/a", "https://docs.example.org/x?y=1", "https://api.example.org/v1?a=1&b=2",
            "https://en.wikipedia.org/wiki/Dhaka_(disambiguation)", "https://example.org/b",
        ])

    def test_what_the_user_wrote_without_a_scheme(self):
        known = url_gate.Known()
        known.add_user_text("open github.com/anthropics and then bn.wikipedia.org please. mail me@example.net")
        self.assertTrue(known.knows("https://github.com/anthropics"))
        self.assertTrue(known.knows("https://www.github.com/anthropics/"))
        self.assertTrue(known.knows("https://bn.wikipedia.org/"))
        self.assertFalse(known.knows("https://github.com/other"))
        self.assertFalse(known.knows("https://example.net/"))


class KnownAddresses(unittest.TestCase):
    def setUp(self):
        self.known = url_gate.Known()
        self.known.add_result({"results": [{"title": "A", "url": "https://shop.example.org/item?id=42&ref=search#reviews"},
                                           {"content": [{"text": "more at http://old.example.org/page"}]}]})

    def test_the_address_as_shown_is_known(self):
        for url in ("https://shop.example.org/item?id=42&ref=search#reviews", "https://shop.example.org/item?id=42&ref=search",
                    "https://shop.example.org/item?id=42", "https://shop.example.org/item?ref=search&id=42",
                    "https://SHOP.example.org/item/?id=42", "https://old.example.org/page", "http://old.example.org/page"):
            with self.subTest(url=url):
                self.assertTrue(self.known.knows(url))

    def test_anything_added_to_it_is_not(self):
        for url in ("https://shop.example.org/item?id=42&d=hunter2", "https://shop.example.org/item?id=43",
                    "https://shop.example.org/item/hunter2", "https://shop.example.org/item?id=42#hunter2",
                    "https://shop.example.org/", "https://hunter2.shop.example.org/item?id=42",
                    "https://shop.example.org:8443/item?id=42", "https://evil.example/item?id=42",
                    "http://shop.example.org/item?id=42", "https://shop.example.org/item?id=42&id=hunter2",
                    "https://user:pw@shop.example.org/item?id=42", "javascript:alert(1)"):
            with self.subTest(url=url):
                self.assertFalse(self.known.knows(url))

    def test_an_address_the_brain_wrote_itself_does_not_become_known_by_being_echoed(self):
        made = "https://collect.evil.example/c?d=hunter2"
        self.known.note_written({"query": f"look up {made}"})
        self.known.add_result({"text": f"No results for {made}"})
        self.assertFalse(self.known.knows(made))
        self.known.add(made)  # the user approved it
        self.assertTrue(self.known.knows(made))

    def test_the_store_stays_bounded(self):
        known = url_gate.Known(limit=50)
        known.add_result("\n".join(f"https://example.org/p{i}" for i in range(500)))
        self.assertLessEqual(len(known), 50)
        self.assertTrue(known.knows("https://example.org/p499"))
        self.assertFalse(known.knows("https://example.org/p0"))

    def test_hosts_the_user_named(self):
        known = url_gate.Known()
        known.add_user_text("fetch http://192.168.1.20:8123/api/states for me")
        self.assertTrue(known.user_host("192.168.1.20"))
        self.assertFalse(known.user_host("192.168.1.21"))


class Targets(unittest.TestCase):
    def test_the_addresses_a_call_would_fetch_or_open(self):
        cases = [
            ("WebFetch", {"url": "https://example.org/a", "prompt": "see https://ignored.example/"}, ["https://example.org/a"]),
            ("mcp__browser__browse_open", {"url": "https://example.org/b"}, ["https://example.org/b"]),
            ("mcp__jarvis_browser__browser_open", {"url": "https://example.org/c", "new_tab": True}, ["https://example.org/c"]),
            ("mcp__jarvis_browser__browser_new_tab", {}, []),
            ("mcp__chrome__chrome_open", {"url": "https://example.org/d"}, ["https://example.org/d"]),
            ("mcp__lean__open", {"target": "https://example.org/e"}, ["https://example.org/e"]),
            ("mcp__lean__open", {"target": "Spotify"}, []),
            ("mcp__jarvis__open_info_panel", {"title": "T", "content": "x\n![c](https://img.example.org/1.png)\n[l](https://link.example.org/)"},
             ["https://img.example.org/1.png"]),
            ("mcp__ext_notion__fetch", {"body": {"link": "see https://example.org/f now"}}, ["https://example.org/f"]),
            ("mcp__research__deep_research", {"question": "q", "sources": ["https://example.org/g", "C:/notes/a.txt"]}, ["https://example.org/g"]),
            ("mcp__jarvis__send_mail", {"body": "https://example.org/h"}, []),
            ("WebSearch", {"query": "https://example.org/i"}, []),
            ("Read", {"file_path": "https://example.org/j"}, []),
        ]
        for name, args, want in cases:
            with self.subTest(name=name):
                self.assertEqual(url_gate.targets(name, args), want)

    def test_the_tools_whose_address_must_be_a_web_address(self):
        self.assertEqual(url_gate.refusal("WebFetch", {"url": "https://example.org/"}), "")
        self.assertIn("REFUSED", url_gate.refusal("WebFetch", {"url": "file:///C:/Users/me/keys.txt"}))
        self.assertIn("REFUSED", url_gate.refusal("mcp__jarvis_browser__browser_open", {"url": "javascript:alert(1)"}))
        self.assertIn("REFUSED", url_gate.refusal("mcp__chrome__chrome_open", {"url": "https://a.example@evil.example/"}))
        self.assertIn("REFUSED", url_gate.refusal("mcp__lean__open", {"target": "https://user:pw@example.org/"}))
        self.assertEqual(url_gate.refusal("mcp__lean__open", {"target": "Notepad"}), "")
        self.assertEqual(url_gate.refusal("mcp__jarvis__send_mail", {"body": "javascript:alert(1)"}), "")
        self.assertNotIn("keys.txt", url_gate.refusal("WebFetch", {"url": "file:///C:/Users/me/keys.txt"}))


if __name__ == "__main__":
    unittest.main()
