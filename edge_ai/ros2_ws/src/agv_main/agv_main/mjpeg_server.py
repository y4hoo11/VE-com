"""カメラの映像を、ブラウザでそのまま見られる MJPEG で配信する（ラズパイ。FLEET-122〜124）。

  http://<ラズパイ>:<port>/video      映像（MJPEG。Web の <img src> で表示できる）
  http://<ラズパイ>:<port>/snapshot   いちばん新しい1枚（JPEG）

自律走行PC を通さずに見せるので、遅れが少ない（目安 0.5 秒以内）。
新しい1枚が来たらすぐ送り、古い1枚はためない（見る側が遅くても、遅れがたまらない）。
ROS を使わないので、ROS の無い環境でもテストできる。
"""
from __future__ import annotations

import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class LatestFrame:
    """いちばん新しい JPEG を1枚だけ持つ。新しい1枚が来たら、待っている配信に知らせる。"""

    def __init__(self) -> None:
        self._cond = threading.Condition()
        self._jpeg: bytes | None = None
        self._seq = 0

    def put(self, jpeg: bytes) -> None:
        with self._cond:
            self._jpeg = jpeg
            self._seq += 1
            self._cond.notify_all()

    def latest(self) -> bytes | None:
        with self._cond:
            return self._jpeg

    def wait_newer(self, seq: int, timeout: float) -> tuple[int, bytes | None]:
        """seq より新しい1枚が来るまで待つ（timeout 秒で諦める）。返すのは (今の番号, 1枚)。"""
        with self._cond:
            self._cond.wait_for(lambda: self._seq != seq, timeout=timeout)
            return self._seq, (self._jpeg if self._seq != seq else None)


def make_handler(frames: LatestFrame, wait_s: float = 2.0):
    class _Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):  # アクセスログは出さない
            pass

        def do_GET(self):  # noqa: N802
            path = self.path.split("?", 1)[0]
            if path == "/snapshot":
                jpg = frames.latest()
                if jpg is None:
                    self.send_error(503)
                    return
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(jpg)))
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(jpg)
                return
            if path != "/video":
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            seq = -1
            try:
                while True:
                    seq, jpg = frames.wait_newer(seq, wait_s)
                    if jpg is None:
                        continue
                    self.wfile.write(b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                                     + str(len(jpg)).encode() + b"\r\n\r\n" + jpg + b"\r\n")
                    self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    return _Handler


def start_server(frames: LatestFrame, port: int, host: str = "0.0.0.0") -> ThreadingHTTPServer:
    """別のスレッドで配信を始める。止めるときは返した server の shutdown()。"""
    srv = ThreadingHTTPServer((host, port), make_handler(frames))
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, name="mjpeg", daemon=True).start()
    return srv
