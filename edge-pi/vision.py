"""Vending glass perspective warp, reflection suppression, and random-slot occupancy detection."""
from collections import deque
from pathlib import Path

import cv2
import numpy as np

DEFAULT_ROWS = (
    (6, ('60', '61', '62', '63', '64', '65', '66', '67')),
    (5, ('51', '53', '55', '57')),
    (4, ('41', '43', '45', '47')),
    (3, ('31', '33', '35', '37')),
    (2, ('21', '23', '25', '27')),
    (1, ('11', '13', '15', '17')),
)


def parse_quad(spec):
    """Parse 'x1,y1;x2,y2;x3,y3;x4,y4' (top-left, top-right, bottom-right, bottom-left)."""
    if not spec or not str(spec).strip():
        return None
    pairs = [p.strip() for p in str(spec).split(';') if p.strip()]
    if len(pairs) != 4:
        raise ValueError('quad는 세미콜론(;)으로 구분된 4개의 x,y 좌표여야 합니다')
    points = []
    for pair in pairs:
        coords = [c.strip() for c in pair.split(',')]
        if len(coords) != 2:
            raise ValueError('각 모서리는 x,y 형식이어야 합니다')
        try:
            x, y = float(coords[0]), float(coords[1])
        except ValueError as error:
            raise ValueError('quad 좌표가 숫자가 아닙니다') from error
        if x < 0 or y < 0:
            raise ValueError('quad 좌표는 0 이상이어야 합니다')
        points.append((x, y))

    all_norm = all(0.0 <= x <= 1.0 and 0.0 <= y <= 1.0 for x, y in points)
    return ('ratio' if all_norm else 'pixel', tuple(points))


def warp_vending_glass(frame, quad, out_width=720, out_height=1080):
    """Warp tilted/distant vending machine glass into a clean upright rectangle."""
    if frame is None or frame.size == 0:
        raise ValueError('빈 프레임은 원근 보정할 수 없습니다')
    if quad is None:
        return frame
    height, width = frame.shape[:2]
    mode, pts = quad
    src = np.array(
        [[x * width, y * height] for x, y in pts] if mode == 'ratio' else list(pts),
        dtype=np.float32,
    )
    dst = np.array(
        [[0.0, 0.0], [out_width - 1.0, 0.0], [out_width - 1.0, out_height - 1.0], [0.0, out_height - 1.0]],
        dtype=np.float32,
    )
    matrix = cv2.getPerspectiveTransform(src, dst)
    return cv2.warpPerspective(frame, matrix, (int(out_width), int(out_height)), flags=cv2.INTER_LINEAR)


class TemporalMedianFilter:
    """Suppress transient hallway people / reflections by pixel-wise temporal median."""

    def __init__(self, window=5):
        self.window = max(1, int(window))
        self._frames = deque(maxlen=self.window)
        self._shape = None

    def push(self, frame):
        if frame is None or frame.size == 0:
            raise ValueError('빈 프레임입니다')
        if self._shape != frame.shape:
            self._frames.clear()
            self._shape = frame.shape
        self._frames.append(frame)
        if len(self._frames) == 1:
            return frame
        stack = np.stack(self._frames, axis=0)
        return np.median(stack, axis=0).astype(np.uint8)


def load_baseline(path):
    if not path:
        return None
    file_path = Path(path)
    if not file_path.is_file():
        return None
    image = cv2.imread(str(file_path))
    return image if image is not None and image.size > 0 else None


class SlotDetector:
    """Detect whether each vending slot contains any packaged bread regardless of brand or slot order."""

    def __init__(
        self,
        rows=DEFAULT_ROWS,
        baseline=None,
        a_std_threshold=2.2,
        b_std_threshold=3.2,
        baseline_diff_threshold=14.0,
        top_margin=0.04,
        bottom_margin=0.12,
    ):
        self.rows = rows
        self.baseline = baseline
        self.a_std_threshold = a_std_threshold
        self.b_std_threshold = b_std_threshold
        self.baseline_diff_threshold = baseline_diff_threshold
        self.top_margin = top_margin
        self.bottom_margin = bottom_margin

    def _is_slot_occupied(self, patch, baseline_patch=None):
        if baseline_patch is not None and baseline_patch.shape == patch.shape:
            lab_cur = cv2.cvtColor(patch, cv2.COLOR_BGR2LAB).astype(np.float32)
            lab_ref = cv2.cvtColor(baseline_patch, cv2.COLOR_BGR2LAB).astype(np.float32)
            diff = np.sqrt(np.sum((lab_cur - lab_ref) ** 2, axis=2))
            changed_ratio = float(np.mean(diff >= self.baseline_diff_threshold))
            mean_diff = float(np.mean(diff))
            return changed_ratio >= 0.22 or mean_diff >= self.baseline_diff_threshold

        # Standalone heuristic (no empty baseline): CIE LAB chroma diversity separates
        # printed bread wrappers from uniform glass reflections and dark empty coils.
        lab = cv2.cvtColor(patch, cv2.COLOR_BGR2LAB).astype(np.float32)
        a_std = float(np.std(lab[:, :, 1]))
        b_std = float(np.std(lab[:, :, 2]))
        l_std = float(np.std(lab[:, :, 0]))
        return (a_std >= self.a_std_threshold and b_std >= self.b_std_threshold and l_std >= 12.0)

    def analyze(self, glass_frame):
        if glass_frame is None or glass_frame.size == 0:
            raise ValueError('분석할 이미지가 비어 있습니다')
        height, width = glass_frame.shape[:2]
        ref_frame = None
        if self.baseline is not None:
            ref_frame = (
                self.baseline
                if self.baseline.shape[:2] == (height, width)
                else cv2.resize(self.baseline, (width, height), interpolation=cv2.INTER_AREA)
            )

        y_top = int(height * self.top_margin)
        y_bottom = max(y_top + len(self.rows) * 16, int(height * (1.0 - self.bottom_margin)))
        usable_h = y_bottom - y_top
        row_h = usable_h / len(self.rows)

        output_rows = []
        filled = 0
        total = 0

        for idx, (floor, slot_ids) in enumerate(self.rows):
            ry0 = int(y_top + idx * row_h)
            ry1 = int(y_top + (idx + 1) * row_h)
            py0 = ry0 + max(2, int((ry1 - ry0) * 0.14))
            py1 = max(py0 + 8, ry1 - max(2, int((ry1 - ry0) * 0.14)))

            col_w = width / len(slot_ids)
            slots_out = []
            for cidx, slot_id in enumerate(slot_ids):
                cx0 = int(cidx * col_w)
                cx1 = int((cidx + 1) * col_w)
                px0 = cx0 + max(2, int((cx1 - cx0) * 0.12))
                px1 = max(px0 + 8, cx1 - max(2, int((cx1 - cx0) * 0.12)))
                patch = glass_frame[py0:py1, px0:px1]
                ref_patch = ref_frame[py0:py1, px0:px1] if ref_frame is not None else None
                occupied = self._is_slot_occupied(patch, ref_patch)
                if occupied:
                    filled += 1
                total += 1
                slots_out.append({'id': slot_id, 'occupied': bool(occupied)})
            output_rows.append({'floor': floor, 'slots': slots_out})

        return {
            'available': filled > 0,
            'filledCount': filled,
            'totalSlots': total,
            'rows': output_rows,
        }
