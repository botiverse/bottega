import unittest

from shop.money import fmt


class FmtTest(unittest.TestCase):
    def test_fmt(self):
        self.assertEqual(fmt(1234), "$12.34")
        self.assertEqual(fmt(1200), "$12.00")
        self.assertEqual(fmt(5), "$0.05")

    def test_fmt_large(self):
        self.assertEqual(fmt(123456), "$1234.56")


if __name__ == "__main__":
    unittest.main()
