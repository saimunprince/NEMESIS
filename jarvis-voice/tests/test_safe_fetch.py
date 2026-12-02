"""Tests for jarvis_voice.safe_fetch (stdlib unittest; run: python -m unittest discover -s tests -t .)."""

from __future__ import annotations

import http.server
import ipaddress
import threading
import unittest

from jarvis_voice import safe_fetch
from jarvis_voice.safe_fetch import FetchError, Raw, UnsafeURL, fetch, vet


def public_resolver(host: str, port: int) -> list[str]:
    return {"public.example": ["93.184.216.34"], "evil.example": ["10.0.0.7"], "mixed.example": ["93.184.216.34", "192.168.1.1"]}.get(host, ["93.184.216.34"])


def no_request(url: str, ip: str, timeout: float) -> Raw:  # pragma: no cover - must not be reached
    raise AssertionError(f"request must not be made for {url} ({ip})")


class VetTests(unittest.TestCase):
    def test_refuses_private_and_special_literals(self) -> None:
        for url in (
            "http://127.0.0.1/", "http://10.1.2.3/x", "http://169.254.169.254/latest/meta-data/", "http://[::1]/",
            "http://192.168.0.10/", "http://172.16.5.5/", "http://0.0.0.0/", "http://100.64.0.1/", "http://[::ffff:127.0.0.1]/",
            "http://[fe80::1]/", "http://localhost:8080/", "http://app.localhost/",
        ):
            with self.subTest(url=url), self.assertRaises(UnsafeURL):
                vet(url, public_resolver)

    def test_refuses_other_schemes_and_credentials(self) -> None:
        for url in ("file:///C:/Windows/win.ini", "ftp://public.example/", "javascript:alert(1)", "http://user:pw@public.example/", "http:///nohost"):
            with self.subTest(url=url), self.assertRaises(UnsafeURL):
                vet(url, public_resolver)

    def test_hostname_resolving_to_private_is_refused(self) -> None:
        with self.assertRaises(UnsafeURL):
            vet("https://evil.example/", public_resolver)
        with self.assertRaises(UnsafeURL):  # one bad address is enough
            vet("https://mixed.example/", public_resolver)

    def test_public_host_allowed(self) -> None:
        self.assertEqual(vet("https://public.example/page", public_resolver), "93.184.216.34")
        self.assertEqual(vet("http://93.184.216.34/", public_resolver), "93.184.216.34")

    def test_fetch_never_requests_private(self) -> None:
        for url in ("http://127.0.0.1/", "http://10.0.0.1/", "http://169.254.169.254/", "http://[::1]/"):
            with self.subTest(url=url), self.assertRaises(UnsafeURL):
                fetch(url, resolve=public_resolver, request=no_request)


class RedirectTests(unittest.TestCase):
    def test_redirect_to_private_is_refused(self) -> None:
        asked: list[str] = []

        def request(url: str, ip: str, timeout: float) -> Raw:
            asked.append(url)
            return Raw(302, {"location": "http://10.0.0.5/admin"}, b"")

        with self.assertRaises(UnsafeURL):
            fetch("https://public.example/start", resolve=public_resolver, request=request)
        self.assertEqual(asked, ["https://public.example/start"])

    def test_redirect_to_hostname_resolving_private_is_refused(self) -> None:
        def request(url: str, ip: str, timeout: float) -> Raw:
            return Raw(301, {"location": "https://evil.example/"}, b"")

        with self.assertRaises(UnsafeURL):
            fetch("https://public.example/", resolve=public_resolver, request=request)

    def test_redirect_to_metadata_and_loopback_refused(self) -> None:
        for target in ("http://169.254.169.254/latest/", "http://[::1]:8080/", "file:///etc/passwd"):
            def request(url: str, ip: str, timeout: float, target: str = target) -> Raw:
                return Raw(307, {"location": target}, b"")

            with self.subTest(target=target), self.assertRaises(UnsafeURL):
                fetch("https://public.example/", resolve=public_resolver, request=request)

    def test_too_many_redirects(self) -> None:
        count = {"n": 0}

        def request(url: str, ip: str, timeout: float) -> Raw:
            count["n"] += 1
            return Raw(302, {"location": f"/hop{count['n']}"}, b"")

        with self.assertRaises(FetchError) as caught:
            fetch("https://public.example/", resolve=public_resolver, request=request)
        self.assertNotIsInstance(caught.exception, UnsafeURL)
        self.assertEqual(count["n"], safe_fetch.MAX_REDIRECTS + 1)

    def test_public_redirect_followed_and_type_checked(self) -> None:
        def request(url: str, ip: str, timeout: float) -> Raw:
            if url.endswith("/a"):
                return Raw(301, {"location": "/b"}, b"")
            return Raw(200, {"content-type": "text/html; charset=utf-8"}, "<p>héllo</p>".encode())

        page = fetch("https://public.example/a", resolve=public_resolver, request=request)
        self.assertEqual(page.final_url, "https://public.example/b")
        self.assertEqual(page.text, "<p>héllo</p>")

    def test_non_text_type_refused(self) -> None:
        def request(url: str, ip: str, timeout: float) -> Raw:
            return Raw(200, {"content-type": "application/pdf"}, b"%PDF")

        with self.assertRaises(FetchError):
            fetch("https://public.example/x.pdf", resolve=public_resolver, request=request)


class _Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", "/page")
            self.end_headers()
            return
        if self.path == "/big":
            body = b"a" * (safe_fetch.MAX_BYTES + 5000)
        else:
            body = b"<html><title>T</title><p>Local page</p></html>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: object) -> None:
        pass


class RealConnectionTests(unittest.TestCase):
    """The real http.client path against a local server (the address policy is relaxed only here)."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        cls.port = cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.shutdown()
        cls.server.server_close()

    def test_default_policy_refuses_local_server(self) -> None:
        with self.assertRaises(UnsafeURL):
            fetch(f"http://127.0.0.1:{self.port}/page")

    def test_redirect_and_cap(self) -> None:
        allow_loopback = lambda ip: ip == ipaddress.ip_address("127.0.0.1")  # noqa: E731
        page = fetch(f"http://127.0.0.1:{self.port}/redirect", allow=allow_loopback)
        self.assertIn("Local page", page.text)
        self.assertEqual(page.redirects, [f"http://127.0.0.1:{self.port}/page"])
        big = fetch(f"http://127.0.0.1:{self.port}/big", allow=allow_loopback)
        self.assertTrue(big.truncated)
        self.assertEqual(len(big.text), safe_fetch.MAX_BYTES)


if __name__ == "__main__":
    unittest.main()
