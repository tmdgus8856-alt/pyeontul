import gzip
import json
import unittest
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


if __name__ == "__main__":
    unittest.main()
