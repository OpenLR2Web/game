import unittest
import tempfile
from pathlib import Path

from preview_fixture import (
    PREVIEW_STRESS_PATH,
    PREVIEW_STRESS_TITLE,
    PREVIEW_MALFORMED_PATH,
    build_malformed_preview_chart,
    build_preview_stress_chart,
    find_indexed_preview_chart,
)
from prepare_preview_site import PUBLIC_FILES, SUBPATH, VERSION, prepare


class PreviewFixtureTests(unittest.TestCase):
    def test_stress_chart_is_large_silent_and_sorted_before_smoke_charts(self):
        path, chart, slots = build_preview_stress_chart()
        self.assertEqual(path, PREVIEW_STRESS_PATH)
        self.assertTrue(chart.startswith(f"#PLAYER 1\n#TITLE {PREVIEW_STRESS_TITLE}\n"))
        self.assertEqual(slots, 120 * 6 * 64)
        self.assertEqual(len(chart.splitlines()), 726)
        self.assertNotIn("#WAV", chart)
        self.assertNotIn("#BMP", chart)
        self.assertLess(max(map(len, chart.splitlines())), 102400)

    def test_large_chart_and_malformed_silent_fixture_stay_bounded(self):
        _, large, slots = build_preview_stress_chart(measures=1000, objects_per_measure=128)
        self.assertEqual(slots, 1000 * 6 * 128)
        self.assertEqual(len(large.splitlines()), 6006)
        self.assertLess(max(map(len, large.splitlines())), 102400)
        path, malformed, title = build_malformed_preview_chart()
        self.assertEqual(path, PREVIEW_MALFORMED_PATH)
        self.assertIn(f"#TITLE {title}", malformed)
        self.assertIn("#BPM not-a-number", malformed)
        self.assertIn("#00011:0Z", malformed)
        self.assertNotIn("#WAV", malformed)
        self.assertNotIn("#BMP", malformed)

    def test_native_database_row_must_match_exact_stress_path_and_title(self):
        good = (PREVIEW_STRESS_TITLE, PREVIEW_STRESS_PATH, 5)
        self.assertEqual(find_indexed_preview_chart([("CloudSmoke5", "x", 5), good]), good)
        self.assertIsNone(find_indexed_preview_chart([("000 PreviewStress", "other/path.bms", 5)]))

    def test_preview_subpath_is_namespaced_and_does_not_purge_root_caches(self):
        source = Path(__file__).resolve().parents[1] / "web/site"
        with tempfile.TemporaryDirectory() as temp:
            target = prepare(source, temp)
            self.assertEqual(target.name, SUBPATH)
            self.assertTrue(all((target / path).is_file() for path in PUBLIC_FILES))
            self.assertTrue((target / "README-preview.txt").is_file())
            index = (target / "index.html").read_text()
            self.assertEqual(index.count(f"?v={VERSION}-preview"), 5)
            sw = (target / "sw.js").read_text()
            self.assertIn(f"openlr2-web-preview-{VERSION}", sw)
            self.assertIn(f"legacy_mpeg_decoder.wasm?v={VERSION}-preview", sw)
            self.assertIn(f"legacy_mpeg_worker.js?v={VERSION}-preview", sw)
            self.assertIn(f"legacy_av_decoder.wasm?v={VERSION}-preview", sw)
            self.assertIn(f"legacy_av_worker.js?v={VERSION}-preview", sw)
            self.assertIn(f"legacy_audio_worker.js?v={VERSION}-preview", sw)
            self.assertTrue((target / "vendor/ffmpeg.LICENSE.txt").is_file())
            self.assertIn("k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME", sw)
            storage = (target / "js/storage.js").read_text()
            self.assertIn(f"openlr2-web-fs-preview-v{VERSION}", storage)
            self.assertIn("openlr2-web-preview-cors-proxy-template-v1", storage)


if __name__ == "__main__":
    unittest.main()
