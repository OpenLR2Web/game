"""Validate deterministic ZIP layout and author-made silent LR2 assets."""
import hashlib
import io
import tempfile
import unittest
import zipfile
from pathlib import Path

try:
    from generate_browser_fixture import make_fixture
except ModuleNotFoundError:
    from tools.generate_browser_fixture import make_fixture
from preview_fixture import presented_pixel


class BrowserFixtureTests(unittest.TestCase):
    def test_bga_screenshot_points_follow_centered_uniform_fit(self):
        self.assertEqual(presented_pixel(335, 135, 1280, 690), (661, 194))
        self.assertEqual(presented_pixel(440, 240, 1280, 690), (812, 345))

    def test_zip_is_deterministic_and_preserves_lr2_root_after_import_strip(self):
        with tempfile.TemporaryDirectory() as tmp:
            first = make_fixture(Path(tmp) / "one.zip").read_bytes()
            second = make_fixture(Path(tmp) / "two.zip").read_bytes()
        self.assertEqual(hashlib.sha256(first).digest(), hashlib.sha256(second).digest())
        with zipfile.ZipFile(io.BytesIO(first)) as archive:
            self.assertIsNone(archive.testzip())
            names = archive.namelist()
            self.assertTrue(names)
            self.assertTrue(all(name.startswith("BrowserFixtureAssets/LR2files/") for name in names))
            retained = {name.removeprefix("BrowserFixtureAssets/") for name in names}
            required = {
                "LR2files/Theme/LR2/Select/select.csv",
                "LR2files/Config/keyconfig_def.xml",
                "LR2files/Config/keyconfig.xml",
                "LR2files/Config/openlr2-keyconfig.xml",
                "LR2files/Config/keyconfig_5.xml",
                "LR2files/Config/openlr2-keyconfig_5.xml",
                "LR2files/Sound/lr2/decide.wav",
                "LR2files/Bgm/LR2 ver sta/select.wav",
                "LR2files/Bgm/LR2 ver sta/decide.wav",
                "LR2files/Sound/lr2.lr2ss",
            }
            self.assertTrue(required.issubset(retained))
            self.assertIn("LR2files/BMS/Smoke/bga-base.bmp", retained)
            self.assertNotIn("LR2files/BMS/Smoke/bga-base.WMV", retained)
            soundset = archive.read(
                "BrowserFixtureAssets/LR2files/Sound/lr2.lr2ss"
            ).decode("ascii")
            self.assertIn("#SELECT,LR2files/Bgm/LR2 ver sta/select.wav", soundset)
            self.assertIn("#DECIDE,LR2files/Bgm/LR2 ver sta/decide.wav", soundset)
            keyconfig = archive.read(
                "BrowserFixtureAssets/LR2files/Config/keyconfig.xml"
            ).decode("ascii")
            self.assertIn("?><keyconfig>", keyconfig)
            self.assertIn("<key01><id>44</id></key01>", keyconfig)
            self.assertIn("<key07><id>44</id></key07>", keyconfig)

    def test_gameplay_skin_isolated_for_native_bga_pixel_assertions(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = make_fixture(Path(tmp) / "fixture.zip")
            with zipfile.ZipFile(path) as archive:
                play = archive.read(
                    "BrowserFixtureAssets/LR2files/Theme/BrowserFixture/play_5.lr2skin"
                ).decode("ascii")
                select = archive.read(
                    "BrowserFixtureAssets/LR2files/Theme/BrowserFixture/select.lr2skin"
                ).decode("ascii")
        self.assertIn("#SRC_BGA,", play)
        self.assertIn("#DST_BGA,0,0,320,120,240,240,", play)
        self.assertNotIn("#DST_IMAGE,", play)
        self.assertIn("#DST_IMAGE,0,0,0,0,640,480,", select)


if __name__ == "__main__":
    unittest.main()
