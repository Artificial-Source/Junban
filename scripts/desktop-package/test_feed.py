import http.client
import json
import select
import tempfile
import threading
import unittest
import urllib.error
from pathlib import Path

from feed import Feed, Offer
from smoke import HTTP, wait_for
from update import overlay


class FeedTests(unittest.TestCase):
    def test_overlay_is_loopback_only_and_requires_signed_version(self):
        with Feed().running() as feed:
            config = overlay(feed.endpoint, "ephemeral-public-key", "0.1.91")
            self.assertEqual(feed.server_address[0], "127.0.0.1")
            self.assertEqual(config["plugins"]["updater"], {
                "pubkey": "ephemeral-public-key", "endpoints": [feed.endpoint], "requireSignedVersion": True,
                "dangerousInsecureTransportProtocol": True, "windows": {"installMode": "passive"},
            })

    def test_requested_payload_is_not_sent_until_relaunch_environment_is_ready(self):
        with tempfile.TemporaryDirectory() as directory, Feed().running() as feed:
            artifact = Path(directory) / "update.exe"
            artifact.write_bytes(b"signed payload bytes")
            ready = threading.Event()
            feed.set(Offer("0.1.91", artifact, "signature", artifact_ready=ready))
            client = http.client.HTTPConnection(*feed.server_address, timeout=3)
            try:
                client.request("GET", "/artifact")
                wait_for("artifact request", lambda: feed.hits() == ["/artifact"], seconds=2)
                self.assertFalse(select.select([client.sock], [], [], 0.1)[0], "response started before release")
                ready.set()
                with client.getresponse() as response:
                    self.assertEqual((response.status, response.read()), (200, b"signed payload bytes"))
            finally:
                ready.set()
                client.close()

    def test_serves_exact_signature_payload_and_targeted_mutations(self):
        with tempfile.TemporaryDirectory() as directory, Feed().running() as feed:
            artifact = Path(directory) / "payload.deb"
            package = b"test artifact" * 2048
            artifact.write_bytes(package)
            for case in ("none", "bad_signature", "interrupted"):
                with self.subTest(case=case):
                    feed.set(Offer("0.1.91", artifact, "exact signature", case))
                    with HTTP.open(feed.endpoint, timeout=2) as response:
                        offer = json.load(response)
                        self.assertEqual((offer["version"], offer["signature"]), ("0.1.91", "exact signature"))
                    with HTTP.open(offer["url"], timeout=2) as response:
                        self.assertEqual(response.headers["Content-Length"], str(len(package)))
                        if case == "interrupted":
                            with self.assertRaises(http.client.IncompleteRead):
                                response.read()
                        else:
                            expected = bytes([package[0] ^ 1]) + package[1:] if case == "bad_signature" else package
                            self.assertEqual(response.read(), expected)
                    self.assertEqual(feed.hits(), ["/update", "/artifact"])

    def test_no_update_unavailable_and_redirect_destinations_are_distinct(self):
        with Feed().running() as feed:
            for case, code in (("no_update", 204), ("feed_unavailable", 503), ("feed_redirect", 302)):
                feed.set(Offer("0.1.91", Path(), "sig", case))
                try:
                    response = HTTP.open(feed.endpoint, timeout=2)
                except urllib.error.HTTPError as error:
                    response = error
                with response:
                    self.assertEqual(response.status, code)
                    if code == 302:
                        self.assertEqual(response.headers["Location"], feed.origin + "/unexpected")
                self.assertEqual(feed.hits(), ["/update"])


if __name__ == "__main__":
    unittest.main()
