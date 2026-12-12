import gzip
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import refresh
from datetime import date, datetime, timedelta

from refresh import ALTERNATIVES, ROOT, SEOUL, active_rows, add_alternatives, validate_catalog


class CatalogTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.baseline = json.loads(gzip.decompress((ROOT / "data/catalog.json.gz").read_bytes()))
        cls.day = date.fromisoformat(cls.baseline["checkedAt"][:10])
        cls.after_expiry = max(date.fromisoformat(p["end"]) for p in cls.baseline["products"]) + timedelta(days=1)

    def test_current_catalog(self):
        validate_catalog(self.baseline, self.day)

    def test_month_end_does_not_carry_expired_offers(self):
        future = self.after_expiry
        self.assertFalse(active_rows(self.baseline, "GS25", future))
        with self.assertRaisesRegex(ValueError, "Outside the publication period"):
            validate_catalog(self.baseline, future)

    def test_failed_secondary_refresh_preserves_current_only(self):
        def fail(_):
            raise OSError("source unavailable")

        for day in (self.day, self.after_expiry):
            payload = {"products": [], "sources": {}}
            add_alternatives(payload, datetime(day.year, day.month, day.day, tzinfo=SEOUL), fail, self.baseline)
            expected = "retained" if day == self.day else "unavailable"
            for store in ALTERNATIVES:
                self.assertEqual(payload["sources"][store]["state"], expected)

    def test_emart_outage_keeps_only_in_period_snapshot(self):
        for day in (self.day, self.after_expiry):
            with TemporaryDirectory() as directory:
                root = Path(directory)
                target = root / "data/catalog.json.gz"
                target.parent.mkdir()
                target.write_bytes(gzip.compress(json.dumps(self.baseline).encode()))
                now = datetime(day.year, day.month, day.day, tzinfo=SEOUL)
                with patch.object(refresh, "ROOT", root), patch.object(refresh, "add_alternatives"):
                    if day == self.day:
                        refresh.publish(now, [], 0, [], False)
                        result = json.loads(gzip.decompress(target.read_bytes()))
                        status = result["sources"]["이마트24"]
                        self.assertEqual(status["state"], "retained")
                        self.assertEqual(status["count"], len(active_rows(self.baseline, "이마트24", day)))
                        self.assertTrue(status["sourceChecked"])
                    else:
                        with self.assertRaisesRegex(ValueError, "Empty catalog"):
                            refresh.publish(now, [], 0, [], False)
                        self.assertEqual(json.loads(gzip.decompress(target.read_bytes())), self.baseline)

    def test_prefers_newer_valid_published_baseline(self):
        checked = datetime.fromisoformat(self.baseline["checkedAt"])
        with TemporaryDirectory() as directory:
            target = Path(directory) / "repo.gz"
            live = Path(directory) / "live.gz"
            refresh.write_catalog(target, self.baseline)
            published = {**self.baseline, "checkedAt": (checked + timedelta(seconds=1)).isoformat()}
            refresh.write_catalog(live, published)
            self.assertEqual(refresh.read_baseline(target, live, checked + timedelta(minutes=1)), published)
            self.assertEqual(refresh.read_baseline(target, live, checked), self.baseline)
            live.write_bytes(b"unavailable")
            self.assertEqual(refresh.read_baseline(target, live, checked), self.baseline)


if __name__ == "__main__":
    unittest.main()
