import io
import os
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import refresh


class CoverageTest(unittest.TestCase):
    def test_degraded_sources_are_visible(self):
        sources = dict(zip(refresh.SOURCES, [
            dict(count=0, state="unavailable"), dict(count=1, state="secondary"),
            dict(count=1, state="retained"), dict(count=1, state="partial")]))
        with TemporaryDirectory() as directory, redirect_stdout(io.StringIO()) as log:
            path = Path(directory) / "summary"
            with patch.dict(os.environ, GITHUB_STEP_SUMMARY=str(path)):
                refresh.report_coverage(dict(checkedAt="2027-01-01", sources=sources))
            self.assertEqual(log.getvalue().count("::warning"), 3)
            for store in sources:
                self.assertIn(f"| {store} |", path.read_text(encoding="utf-8"))
