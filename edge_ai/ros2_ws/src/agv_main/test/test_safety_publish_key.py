"""agv/safety を知らせ直す条件（safety_publish_key）のテスト"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from agv_main.safety import CLEAR, SLOW, safety_publish_key  # noqa: E402


class TestSafetyPublishKey(unittest.TestCase):
    def test_減速中にスロットルが変われば知らせ直す(self):
        a = safety_publish_key(SLOW, "前方障害物で減速 1.50m", 0.120)
        b = safety_publish_key(SLOW, "前方障害物で減速 1.40m", 0.110)
        self.assertNotEqual(a, b)

    def test_距離の数字だけが変わっても知らせ直さない(self):
        a = safety_publish_key(SLOW, "前方障害物で減速 1.50m", 0.120)
        b = safety_publish_key(SLOW, "前方障害物で減速 1.40m", 0.1201)
        self.assertEqual(a, b)

    def test_状態が変われば知らせ直す(self):
        self.assertNotEqual(safety_publish_key(CLEAR, "", 0.1), safety_publish_key(SLOW, "前方障害物で減速 1.5m", 0.1))


if __name__ == "__main__":
    unittest.main()
