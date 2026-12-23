import gzip
import json
import unittest
from threading import Barrier
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import refresh
import alternatives
from datetime import date, datetime, timedelta

from refresh import ALTERNATIVES, ROOT, SEOUL, active_rows, add_alternatives, validate_catalog


class CatalogTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.baseline = json.loads(gzip.decompress((ROOT / "data/catalog.json.gz").read_bytes()))
        cls.day = date.fromisoformat(cls.baseline["checkedAt"][:10])
        cls.after_expiry = max(date.fromisoformat(p["end"]) for p in cls.baseline["products"]) + timedelta(days=1)

    def test_seven_landing_failures_are_concurrent_and_isolated(self):
        barrier = Barrier(len(refresh.SEVEN_PROMOTIONS), timeout=5)

        def outage(url):
            barrier.wait()
            raise OSError("timeout")

        with patch.object(refresh, "fetch", outage):
            rows, failed = refresh.collect_seven(datetime.fromisoformat(self.baseline["checkedAt"]))
        self.assertEqual(rows, [])
        self.assertEqual(failed, set(refresh.SEVEN_PROMOTIONS))

    def test_empty_response_is_retried_then_handled(self):
        with patch.object(refresh, "urlopen") as request, patch.object(refresh.time, "sleep"):
            request.return_value.__enter__.return_value.read.return_value = b""
            with self.assertRaisesRegex(ValueError, "Unreadable"):
                refresh.fetch(refresh.SOURCES["세븐일레븐"])
            self.assertEqual(request.call_count, 3)

    def test_official_snapshot_limits(self):
        rows = active_rows(self.baseline, "세븐일레븐", self.day)
        now = datetime.fromisoformat(self.baseline["checkedAt"])
        promo = rows[0]["promo"]
        with TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "scripts").mkdir()
            refresh.write_catalog(root / "scripts/seven.json.gz", dict(self.baseline, complete=[promo]))
            with patch.object(refresh, "ROOT", root):
                result, failed = refresh.supplement_seven(now, {}, rows[:1], {promo})
                self.assertEqual(result[0], rows[0])
                self.assertEqual([p["id"] for p in result], [p["id"] for p in rows if p["promo"] == promo])
                self.assertFalse(failed)
                for when, baseline in [(now, self.baseline), (now - timedelta(days=1), {}),
                                       (now + timedelta(days=32), {})]:
                    self.assertEqual(refresh.supplement_seven(when, baseline, [], {promo}), ([], {promo}))

    def test_zero_seven_totals_keep_only_active_offers(self):
        doc = refresh.html.fromstring('<html><script>intTotalCount = "0"</script></html>')
        now = datetime.fromisoformat(self.baseline["checkedAt"])
        with patch.object(refresh, "fetch", return_value=doc):
            rows, failed = refresh.collect_seven(now)
        self.assertEqual(rows, [])
        self.assertEqual(failed, set(refresh.SEVEN_PROMOTIONS))
        with TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "data/catalog.json.gz"
            target.parent.mkdir()
            refresh.write_catalog(target, self.baseline)
            with patch.object(refresh, "ROOT", root), patch.object(refresh, "add_alternatives"):
                refresh.publish(now, [], 0, rows, failed)
            result = json.loads(gzip.decompress(target.read_bytes()))
            status = result["sources"]["세븐일레븐"]
            self.assertEqual(status["state"], "retained")
            self.assertEqual(status["count"], len(active_rows(self.baseline, "세븐일레븐", self.day)))
            self.assertEqual(status["olderCount"], 0)

    def test_emart_truncated_page_cannot_replace_catalog(self):
        doc = refresh.html.fromstring(
            '<html><script>const pageLength = "20"; const totalCount = "3217";</script>'
            '<body><div class="itemWrap"></div></body></html>')
        self.assertEqual(refresh.emart_page_counts(doc), (3217, 20))
        with patch.object(refresh, "fetch", return_value=doc):
            with self.assertRaisesRegex(ValueError, "Incomplete Emart page 1"):
                refresh.collect_emart(datetime.fromisoformat(self.baseline["checkedAt"]), None)
        with self.assertRaisesRegex(ValueError, "totalCount"):
            refresh.emart_page_counts(refresh.html.fromstring("<html></html>"))

    def test_secondary_wrong_store_rejected_before_parsing_products(self):
        for heading, summary in (("GS25", "CU"), ("CU", "GS25"), ("GS25", "GS25"), ("CU", "CU")):
            page = refresh.html.fromstring(
                f'<h1>{heading} 12월 행사 상품</h1><p>{summary} 공식 기준</p>')
            for store in ALTERNATIVES:
                if heading == summary == store:
                    continue
                with self.subTest(store=store, heading=heading, summary=summary):
                    with self.assertRaisesRegex(ValueError, "store mismatch"):
                        alternatives.collect(store, self.day, lambda _: page, [])

    def test_secondary_source_requires_matching_calendar_year(self):
        for store in ALTERNATIVES:
            page = refresh.html.fromstring(
                f'<main data-promo-month-end="2026-12-31"><h1>{store} 12월 행사 상품</h1>'
                f'<p>12월 1일~31일 · 0개 · {store} 공식 기준 (12월 22일 확인)</p></main>')
            def read(year):
                return alternatives.collect(store, date(year, 12, 22), lambda _: page, [])
            self.assertEqual(read(2026)[1]["sourceChecked"], "2026-12-22")
            for year in (2025, 2027):
                with self.assertRaisesRegex(ValueError, "year or end"):
                    read(year)
            page.set("data-promo-month-end", "2026-12-30")
            with self.assertRaisesRegex(ValueError, "year or end"):
                read(2026)
            del page.attrib["data-promo-month-end"]
            with self.assertRaisesRegex(ValueError, "Missing or ambiguous"):
                read(2026)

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

    def test_secondary_snapshot_guard(self):
        for case in ("empty", "older", "same", "expired"):
            day = self.after_expiry if case == "expired" else self.day
            now = datetime.combine(day, datetime.min.time(), tzinfo=SEOUL)
            payload = {"products": [], "sources": {}}

            def collect(store, today, fetch, official):
                rows = active_rows(self.baseline, store, today)
                status = self.baseline["sources"][store].copy()
                if case in ("empty", "expired"):
                    return [], dict(status, count=0)
                if case == "older":
                    checked = date.fromisoformat(status["sourceChecked"]) - timedelta(days=1)
                    return [dict(p, sourceChecked=str(checked)) for p in rows], dict(status, sourceChecked=str(checked))
                return rows, status

            with patch.object(refresh, "collect", collect):
                add_alternatives(payload, now, None, self.baseline)
            for store in ALTERNATIVES:
                with self.subTest(case=case, store=store):
                    expected = {"same": "secondary", "expired": "unavailable"}.get(case, "retained")
                    status = payload["sources"][store]
                    self.assertEqual(status["state"], expected)
                    actual = [p for p in payload["products"] if p["store"] == store]
                    self.assertEqual(actual, active_rows(self.baseline, store, day))
                    self.assertEqual(status["count"], len(actual))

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
                        refresh.publish(now, [], 0, [], set(refresh.SEVEN_PROMOTIONS))
                        result = json.loads(gzip.decompress(target.read_bytes()))
                        status = result["sources"]["이마트24"]
                        self.assertEqual(status["state"], "retained")
                        self.assertEqual(status["count"], len(active_rows(self.baseline, "이마트24", day)))
                        self.assertTrue(status["sourceChecked"])
                    else:
                        with self.assertRaisesRegex(ValueError, "Empty catalog"):
                            refresh.publish(now, [], 0, [], set(refresh.SEVEN_PROMOTIONS))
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

    def test_partial_seven_refresh_retains_only_incomplete_promotions(self):
        old = active_rows(self.baseline, "세븐일레븐", self.day)
        fresh = next(p for p in old if p["promo"] == "1+1")
        expected = {p["id"] for p in old if p["promo"] == "2+1"}
        self.assertTrue(expected)
        with TemporaryDirectory() as directory:
            root = Path(directory)
            target = root / "data/catalog.json.gz"
            target.parent.mkdir()
            refresh.write_catalog(target, self.baseline)
            now = datetime(self.day.year, self.day.month, self.day.day, tzinfo=SEOUL)
            with patch.object(refresh, "ROOT", root), patch.object(refresh, "add_alternatives"):
                refresh.publish(now, [], 0, [fresh], {"2+1"})
            result = json.loads(gzip.decompress(target.read_bytes()))
            actual = active_rows(result, "세븐일레븐", self.day)
            self.assertEqual({p["id"] for p in actual}, expected | {fresh["id"]})
            self.assertTrue(all(p.get("sourceChecked") for p in actual if p["id"] in expected))
            self.assertEqual(result["sources"]["세븐일레븐"]["state"], "partial")


if __name__ == "__main__":
    unittest.main()
