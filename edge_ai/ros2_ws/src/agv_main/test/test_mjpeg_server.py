"""mjpeg_server（画面のカメラの映像を直接配信する。FLEET-122〜124）のテスト。ROS は使わない。"""
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agv_main.mjpeg_server import LatestFrame, start_server  # noqa: E402

JPG1 = b"\xff\xd8one\xff\xd9"
JPG2 = b"\xff\xd8two\xff\xd9"


class LatestFrameTest(unittest.TestCase):
    def test_keeps_only_the_newest(self):
        f = LatestFrame()
        self.assertIsNone(f.latest())
        f.put(JPG1)
        f.put(JPG2)
        self.assertEqual(f.latest(), JPG2)

    def test_wait_newer_returns_at_once_when_a_newer_frame_exists(self):
        f = LatestFrame()
        f.put(JPG1)
        seq, jpg = f.wait_newer(-1, timeout=1.0)
        self.assertEqual(jpg, JPG1)
        t0 = time.time()
        seq2, jpg2 = f.wait_newer(seq, timeout=0.2)   # 新しい1枚が無い → 待って諦める
        self.assertIsNone(jpg2)
        self.assertEqual(seq2, seq)
        self.assertGreaterEqual(time.time() - t0, 0.15)

    def test_wait_newer_wakes_up_when_a_frame_arrives(self):
        f = LatestFrame()
        f.put(JPG1)
        seq, _ = f.wait_newer(-1, timeout=1.0)
        threading.Timer(0.05, f.put, args=(JPG2,)).start()
        t0 = time.time()
        _, jpg = f.wait_newer(seq, timeout=2.0)
        self.assertEqual(jpg, JPG2)
        self.assertLess(time.time() - t0, 0.5)   # 待ち時間いっぱいまで待たない


class ServerTest(unittest.TestCase):
    def setUp(self):
        self.frames = LatestFrame()
        self.srv = start_server(self.frames, 0, host="127.0.0.1")   # 0 = 空いている番号
        self.base = f"http://127.0.0.1:{self.srv.server_address[1]}"

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()

    def test_snapshot_is_503_before_the_first_frame_and_the_newest_after(self):
        with self.assertRaises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(self.base + "/snapshot", timeout=2)
        self.assertEqual(e.exception.code, 503)
        self.frames.put(JPG1)
        self.frames.put(JPG2)
        with urllib.request.urlopen(self.base + "/snapshot", timeout=2) as r:
            self.assertEqual(r.read(), JPG2)
            self.assertEqual(r.headers["Content-Type"], "image/jpeg")

    def test_video_sends_new_frames_as_mjpeg(self):
        self.frames.put(JPG1)
        with urllib.request.urlopen(self.base + "/video", timeout=2) as r:
            self.assertIn("multipart/x-mixed-replace", r.headers["Content-Type"])
            self.assertEqual(r.headers["Access-Control-Allow-Origin"], "*")
            first = r.read(len(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: 8\r\n\r\n") + len(JPG1))
            self.assertTrue(first.endswith(JPG1))
            self.frames.put(JPG2)
            second = r.read(2 + len(first))   # 前の1枚の後ろの \r\n と、次の1枚
            self.assertTrue(second.endswith(JPG2))

    def test_unknown_path_is_404(self):
        with self.assertRaises(urllib.error.HTTPError) as e:
            urllib.request.urlopen(self.base + "/other", timeout=2)
        self.assertEqual(e.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
