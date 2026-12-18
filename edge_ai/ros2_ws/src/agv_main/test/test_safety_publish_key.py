"""agv/safety を知らせ直す条件（safety_publish_key・safety_should_publish）のテスト"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from agv_main.safety import CLEAR, HOLD, SLOW, safety_publish_key, safety_should_publish  # noqa: E402


def published(events: list[tuple[float, str, str, float]]) -> list[float]:
    """(時刻, 状態, 理由, スロットル) の並びを順に流して、知らせた時刻を返す"""
    out: list[float] = []
    prev_key, prev_t = None, 0.0
    for t, state, reason, thr in events:
        key = safety_publish_key(state, reason, thr)
        if safety_should_publish(prev_key, prev_t, key, t):
            out.append(t)
            prev_key, prev_t = key, t
    return out


class TestSafetyPublish(unittest.TestCase):
    def test_ふだんの走行では_スロットルが変わっても1秒に1回(self):
        # Nav2 の指令で、20Hz の制御のたびにスロットルが変わる
        ev = [(i * 0.05, CLEAR, "", 0.10 + 0.001 * (i % 7)) for i in range(60)]   # 3 秒
        self.assertEqual(published(ev), [0.0, 1.0, 2.0])

    def test_減速中はスロットルが変わると知らせる_ただし0_1秒に1回まで(self):
        ev = [(i * 0.05, SLOW, f"前方障害物で減速 {1.5 - i * 0.01:.2f}m", 0.13 - 0.002 * i) for i in range(20)]   # 1 秒
        times = published(ev)
        self.assertEqual(len(times), 10)
        self.assertTrue(all(b - a >= 0.1 - 1e-9 for a, b in zip(times, times[1:])))

    def test_減速中でも_距離の数字だけが変わったら知らせない(self):
        ev = [(0.0, SLOW, "前方障害物で減速 1.50m", 0.12), (0.3, SLOW, "前方障害物で減速 1.40m", 0.12)]
        self.assertEqual(published(ev), [0.0])

    def test_状態が変わったらすぐ知らせる(self):
        ev = [(0.0, CLEAR, "", 0.1), (0.01, SLOW, "前方障害物で減速 1.5m", 0.1), (0.02, HOLD, "前方障害物 0.4m", 0.0)]
        self.assertEqual(published(ev), [0.0, 0.01, 0.02])


if __name__ == "__main__":
    unittest.main()
