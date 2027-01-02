"""Run from the project root with python3 -m unittest discover -s tests."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.build_lfm import build, point


class LfmTest(unittest.TestCase):
    def test_accumulation_and_grid_height(self):
        fields = dict(temp=[273.15], rh=[95], sp=[90000], msl=[100000], acc=[5.25])
        temperature, rh, rain, height = point(fields, 0, 3)
        self.assertEqual((temperature, rh, rain), (0, 95, 2.25))
        self.assertTrue(800 < height < 900)
        self.assertIsNone(point(fields, 0, 10))
        self.assertIsNone(point(fields, 0, 9999))

    def test_missing_predecessor_and_mixed_runs(self):
        def fake_read(path, indices, init, hour):
            return {k: [v] * len(indices) for k, v in
                    dict(temp=270, rh=85, sp=94000, msl=100000, acc=hour * 2).items()}

        with tempfile.TemporaryDirectory() as tmp, patch('scripts.build_lfm.read_hour', fake_read):
            folder = Path(tmp)
            for hour in (1, 2, 4, 5, 11, 12):
                (folder / f'Z__C_RJTD_20260101010000_LFM_GPV_Rjp_Gll1km_Lsurf_FH{hour:02}00_grib2.bin').touch()
            result = build(folder)['points']['7467b4b9']
            self.assertEqual(list(result), [1, 2, 5])
            self.assertTrue(all(row[2] == 2 for row in result.values()))
            (folder / 'Z__C_RJTD_20260101020000_LFM_GPV_Rjp_Gll1km_Lsurf_FH0100_grib2.bin').touch()
            with self.assertRaises(ValueError):
                build(folder)
