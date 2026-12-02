"""Background-task WebFetch: a public-looking name that resolves to a private address is refused."""
import unittest
from unittest import mock

from jarvis_voice.tasks import guard


class PublicUrlDnsTest(unittest.TestCase):
    def test_name_resolving_to_private_address_is_refused(self):
        for address in ("127.0.0.1", "10.0.0.5", "192.168.1.20", "169.254.169.254", "::1", "::ffff:127.0.0.1"):
            with mock.patch.object(guard, "resolve", return_value=[address]):
                self.assertFalse(guard.public_url("https://looks-public.example.com/x"), address)

    def test_name_resolving_to_public_address_is_allowed(self):
        with mock.patch.object(guard, "resolve", return_value=["93.184.216.34"]):
            self.assertTrue(guard.public_url("https://example.com/page"))

    def test_mixed_answers_are_refused(self):
        with mock.patch.object(guard, "resolve", return_value=["93.184.216.34", "10.0.0.1"]):
            self.assertFalse(guard.public_url("https://example.com/"))

    def test_lookup_failure_is_refused(self):
        with mock.patch.object(guard, "resolve", side_effect=OSError("no such host")):
            self.assertFalse(guard.public_url("https://nope.example.com/"))

    def test_literals_and_local_names_unchanged(self):
        self.assertFalse(guard.public_url("http://127.0.0.1/"))
        self.assertFalse(guard.public_url("http://intranet/"))
        self.assertFalse(guard.public_url("http://printer.local/"))
        self.assertFalse(guard.public_url("ftp://example.com/"))
        self.assertTrue(guard.public_url("https://93.184.216.34/"))


if __name__ == "__main__":
    unittest.main()
