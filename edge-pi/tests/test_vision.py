from pathlib import Path
import sys
import unittest

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from vision import DEFAULT_ROWS, SlotDetector, TemporalMedianFilter, parse_quad, warp_vending_glass


class QuadWarpTests(unittest.TestCase):
    def test_parse_and_warp_upright(self):
        quad = parse_quad('0.1,0.1;0.9,0.1;0.9,0.9;0.1,0.9')
        src = np.zeros((500, 500, 3), dtype=np.uint8)
        warped = warp_vending_glass(src, quad, out_width=720, out_height=1080)
        self.assertEqual(warped.shape, (1080, 720, 3))

    def test_invalid_quad_rejected(self):
        for bad in ('0.1,0.1;0.9,0.1', '0.1;0.2;0.3;0.4', '-0.1,0;1,0;1,1;0,1'):
            with self.assertRaises(ValueError):
                parse_quad(bad)


class ReflectionFilterTests(unittest.TestCase):
    def test_temporal_median_removes_transient_reflection(self):
        filt = TemporalMedianFilter(window=5)
        base = np.full((60, 60, 3), 40, dtype=np.uint8)
        glare = base.copy()
        glare[10:50, 10:50] = 240  # Brief passerby reflection on 1 of 5 frames

        filt.push(base)
        filt.push(base)
        filt.push(glare)
        filt.push(base)
        clean = filt.push(base)
        self.assertLess(int(np.max(clean)), 60)


class SlotDetectorTests(unittest.TestCase):
    def _make_empty_vending(self):
        # Dark uniform backplate + subtle neutral gray spiral rings
        img = np.full((600, 400, 3), 38, dtype=np.uint8)
        for y in range(40, 520, 80):
            cv2.circle(img, (100, y), 18, (90, 90, 90), 2)
        return img

    def test_empty_and_random_bread_positions(self):
        det = SlotDetector()
        empty = self._make_empty_vending()
        res_empty = det.analyze(empty)
        self.assertFalse(res_empty['available'])
        self.assertEqual(res_empty['filledCount'], 0)
        self.assertEqual(res_empty['totalSlots'], 28)

        # Place colorful patterned bread wrappers on slots 51, 45, and 23
        with_bread = empty.copy()
        y_top = int(600 * det.top_margin)
        y_bot = int(600 * (1.0 - det.bottom_margin))
        row_h = (y_bot - y_top) / len(DEFAULT_ROWS)
        targets = {(5, 0), (4, 2), (2, 1)}  # 51, 45, 23
        for idx, (floor, ids) in enumerate(DEFAULT_ROWS):
            ry0 = int(y_top + idx * row_h) + 12
            ry1 = int(y_top + (idx + 1) * row_h) - 12
            col_w = 400 / len(ids)
            for cidx, _sid in enumerate(ids):
                if (floor, cidx) in targets:
                    cx0 = int(cidx * col_w) + 15
                    cx1 = int((cidx + 1) * col_w) - 15
                    # Colorful printed wrapper pattern (orange + cream + green stripes)
                    mid_x = (cx0 + cx1) // 2
                    with_bread[ry0:ry1, cx0:mid_x] = (30, 120, 240)
                    with_bread[ry0:ry1, mid_x:cx1] = (90, 210, 180)
                    cv2.rectangle(with_bread, (cx0 + 4, ry0 + 4), (cx1 - 4, ry1 - 4), (240, 240, 245), 3)

        res_bread = det.analyze(with_bread)
        self.assertTrue(res_bread['available'])
        self.assertEqual(res_bread['filledCount'], 3)
        occupied_ids = {s['id'] for r in res_bread['rows'] for s in r['slots'] if s['occupied']}
        self.assertEqual(occupied_ids, {'51', '45', '23'})
