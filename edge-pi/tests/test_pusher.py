from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import sys
import threading
import unittest

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from pusher import MotionGate, PusherRunner, apply_crop, is_operating_window_kst, parse_crop, push_frame, push_heartbeat


class CropTests(unittest.TestCase):
    def test_ratio_and_pixel_crop(self):
        frame = np.zeros((100, 200, 3), dtype=np.uint8)
        ratio = parse_crop('0.1,0.2,0.5,0.5')
        self.assertEqual(apply_crop(frame, ratio).shape, (50, 100, 3))

        pixel = parse_crop('10,20,60,40')
        self.assertEqual(apply_crop(frame, pixel).shape, (40, 60, 3))

    def test_invalid_crop_rejected(self):
        for bad in ('10,20', '0.5,0.5,0.8,0.5', '-1,0,10,10', '0,0,0,10'):
            with self.assertRaises(ValueError):
                parse_crop(bad)


class MotionGateTests(unittest.TestCase):
    def test_upload_only_on_change_and_heartbeat_when_idle(self):
        gate = MotionGate(threshold=3.0, min_interval=2.0, heartbeat_interval=30.0)
        base = np.full((120, 160, 3), 80, dtype=np.uint8)
        changed = base.copy()
        changed[20:100, 20:140] = 220

        self.assertEqual(gate.decide(base, now=0.0), 'upload')
        self.assertEqual(gate.decide(changed, now=1.0), 'skip')
        self.assertEqual(gate.decide(base, now=5.0), 'skip')
        self.assertEqual(gate.decide(base, now=31.0), 'heartbeat')
        self.assertEqual(gate.decide(base, now=35.0), 'skip')
        self.assertEqual(gate.decide(changed, now=36.0), 'upload')


class OperatingWindowTests(unittest.TestCase):
    def test_kst_weekday_and_weekend_windows(self):
        # 2026-12-14 is Monday; 00:00 UTC == 09:00 KST
        mon_open = datetime(2026, 12, 14, 0, 0, tzinfo=timezone.utc)
        mon_night = datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc)  # 21:00 KST
        sun_noon = datetime(2026, 12, 13, 3, 0, tzinfo=timezone.utc)   # Sunday 12:00 KST

        self.assertTrue(is_operating_window_kst(mon_open))
        self.assertFalse(is_operating_window_kst(mon_night))
        self.assertFalse(is_operating_window_kst(sun_noon))


class PusherIntegrationTests(unittest.TestCase):
    def test_push_frame_and_heartbeat_over_http(self):
        received = []

        class Receiver(BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def do_POST(self):
                length = int(self.headers.get('Content-Length', '0'))
                body = self.rfile.read(length)
                received.append({
                    'path': self.path,
                    'auth': self.headers.get('Authorization'),
                    'ctype': self.headers.get('Content-Type'),
                    'body': body,
                })
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"ok":true}')

        server = HTTPServer(('127.0.0.1', 0), Receiver)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = f'http://127.0.0.1:{server.server_port}/api/device/frame'
            ok, jpeg = cv2.imencode('.jpg', np.zeros((32, 32, 3), dtype=np.uint8))
            self.assertTrue(ok)
            status1, _ = push_frame(url, 'secret-tok', jpeg.tobytes(), width=32, height=32, sample=True)
            status2, _ = push_heartbeat(url, 'secret-tok')
            self.assertEqual((status1, status2), (200, 200))
            self.assertEqual(received[0]['auth'], 'Bearer secret-tok')
            self.assertEqual(received[0]['ctype'], 'image/jpeg')
            self.assertTrue(received[1]['path'].endswith('heartbeat=1'))
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=2)

    def test_auto_reopen_backoff_without_sample_fallback(self):
        attempts = 0
        sleeps = []
        uploaded = []

        class FlakySource:
            def read(self):
                return np.full((32, 32, 3), 100, dtype=np.uint8)

            def close(self):
                pass

        def factory():
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise RuntimeError('USB disconnected')
            return FlakySource()

        runner = PusherRunner(
            upload_url='https://example.vercel.app/api/device/frame',
            token='tok',
            source_factory=factory,
            gate=MotionGate(),
            always_on=True,
            sleep_fn=sleeps.append,
            push_frame_fn=lambda *a, **kw: uploaded.append(a[2]),
        )
        self.assertFalse(runner.step())
        self.assertEqual(sleeps, [3.0])
        self.assertTrue(runner.step())
        self.assertEqual(len(uploaded), 1)
