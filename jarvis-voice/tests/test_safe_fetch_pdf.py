"""safe_fetch: PDF responses only when asked for (allow_pdf), raw bytes in Page.data (E4)."""

from __future__ import annotations

import unittest

from jarvis_voice.safe_fetch import PDF_TYPE, FetchError, Raw, UnsafeURL, fetch


def public_resolver(host: str, port: int) -> list[str]:
    return ["93.184.216.34"]


def serve(headers: dict[str, str], body: bytes):
    def request(url: str, ip: str, timeout: float) -> Raw:
        return Raw(200, headers, body)

    return request


class PdfFetchTests(unittest.TestCase):
    def test_pdf_refused_by_default(self) -> None:
        with self.assertRaises(FetchError):
            fetch("https://public.example/a.pdf", resolve=public_resolver, request=serve({"content-type": "application/pdf"}, b"%PDF-1.7 x"))

    def test_pdf_allowed_when_asked(self) -> None:
        page = fetch(
            "https://public.example/a.pdf", resolve=public_resolver,
            request=serve({"content-type": "application/pdf"}, b"%PDF-1.7 body"), allow_pdf=True,
        )
        self.assertEqual(page.content_type, PDF_TYPE)
        self.assertEqual(page.data, b"%PDF-1.7 body")
        self.assertEqual(page.text, "")

    def test_octet_stream_pdf_by_magic_only(self) -> None:
        page = fetch("https://public.example/f", resolve=public_resolver,
                     request=serve({"content-type": "application/octet-stream"}, b"%PDF-1.4 x"), allow_pdf=True)
        self.assertEqual(page.content_type, PDF_TYPE)
        with self.assertRaises(FetchError):
            fetch("https://public.example/f", resolve=public_resolver,
                  request=serve({"content-type": "application/octet-stream"}, b"MZ\x90\x00"), allow_pdf=True)

    def test_text_pages_unchanged(self) -> None:
        page = fetch("https://public.example/", resolve=public_resolver,
                     request=serve({"content-type": "text/html"}, b"<p>hi</p>"), allow_pdf=True)
        self.assertEqual((page.content_type, page.text, page.data), ("text/html", "<p>hi</p>", b""))

    def test_pdf_still_needs_a_public_address(self) -> None:
        with self.assertRaises(UnsafeURL):
            fetch("http://10.0.0.5/a.pdf", request=serve({"content-type": "application/pdf"}, b"%PDF-"), allow_pdf=True)


if __name__ == "__main__":
    unittest.main()
