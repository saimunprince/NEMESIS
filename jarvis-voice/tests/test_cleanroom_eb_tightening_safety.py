"""Safety tightening (a) of the engine-b clean-room rewrite: loopback spellings in web addresses.

Owner finding (docs/cleanroom/engine-b.md, safety.py): `web_address_refusal` let `[::1]:port`,
the long IPv6 loopback, `127.1` and `0x7f000001` through to the app's own check. The engine now
reads a host the way the C library does (short and numeric IPv4 forms, octal and hex parts) and
splits a bracketed IPv6 host from its port, so every spelling of this PC is refused here too.
"""

from __future__ import annotations

import unittest

from jarvis_voice import safety

LOCAL = "this PC, the local network and private addresses never open in the Jarvis Browser"


class LoopbackSpellings(unittest.TestCase):
    def test_every_spelling_of_this_pc_is_refused(self):
        for url in (
            "http://[::1]:8080/",
            "http://[::1]/",
            "http://[0:0:0:0:0:0:0:1]/",
            "http://[0:0:0:0:0:0:0:1]:3000/x",
            "http://127.1/",
            "http://127.0.1:8000/",
            "http://0x7f000001/",
            "http://0x7f.1/",
            "http://0177.0.0.1/",
            "http://017700000001/",
            "http://2130706433/",
            "http://127.255.255.254/",
            "http://0.0.0.0:5000/",
            "http://0/",
            "http://[::]/",
            "http://[::ffff:127.0.0.1]/",
            "http://[::ffff:7f00:1]:80/",
            "http://LOCALHOST./",
        ):
            with self.subTest(url=url):
                self.assertEqual(safety.web_address_refusal(url), LOCAL)

    def test_private_networks_in_short_forms_are_refused(self):
        for url in ("http://10.1/", "http://0xa000001/", "http://192.168.1/", "http://[::ffff:192.168.0.1]/",
                    "http://[fe80::1%25eth0]/", "http://[fd00::5]:8080/"):
            with self.subTest(url=url):
                self.assertEqual(safety.web_address_refusal(url), LOCAL)

    def test_public_addresses_still_open(self):
        for url in ("https://example.com:8443/a", "http://8.8.8.8/", "https://[2606:4700:4700::1111]/",
                    "https://[2606:4700:4700::1111]:443/x", "http://1.1/", "https://www.example.org/path?q=127.1"):
            with self.subTest(url=url):
                self.assertEqual(safety.web_address_refusal(url), "")

    def test_the_browser_tools_refuse_them(self):
        for tool in ("mcp__jarvis_browser__browser_open", "mcp__jarvis_browser__browser_new_tab",
                     "mcp__workspace__workspace_open_panel"):
            with self.subTest(tool=tool):
                verdict = safety.review_tool(tool, {"url": "http://[::1]:8080/"})
                self.assertEqual(verdict, safety.Verdict("deny", LOCAL))

@unittest.skipUnless(safety.IS_WINDOWS, "Windows core folders")
class FilteredListingThroughAPipe(unittest.TestCase):
    """A drive listing narrowed by a later Where-Object / -Filter wildcard that names a core folder."""

    def test_a_core_folder_picked_by_a_filter_piece_is_refused(self):
        for command in (
            'Get-ChildItem C:\\ -Directory | Where-Object Name -like "Win*" | Remove-Item -Recurse -Force',
            "Get-ChildItem C:\\ -Filter Win* | Remove-Item -Recurse",
            'Get-ChildItem C:\\ | ?{ $_.Name -like "Prog*" } | Remove-Item -Recurse',
        ):
            with self.subTest(command=command):
                self.assertEqual(safety.review_powershell(command, "", False).action, "deny")

    def test_an_ordinary_filtered_delete_is_not_refused_by_the_core_rule(self):
        for command in (
            'Get-ChildItem C:\\work -Directory | Where-Object Name -like "old*" | Remove-Item -Recurse',
            "Get-ChildItem C:\\Users\\me\\Downloads -Filter *.tmp | Remove-Item",
        ):
            with self.subTest(command=command):
                self.assertEqual(safety.review_powershell(command, "", False).action, "allow")


if __name__ == "__main__":
    unittest.main()
