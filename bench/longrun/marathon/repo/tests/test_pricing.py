import unittest

from shop import pricing
from shop.catalog import load_catalog


class PricingTest(unittest.TestCase):
    def tearDown(self):
        pricing.DISCOUNTS.clear()

    def test_no_discount(self):
        catalog = load_catalog()
        self.assertEqual(pricing.line_price("A-101", 2, catalog), 2 * catalog["A-101"].price)

    def test_discount(self):
        pricing.DISCOUNTS["A-101"] = 0.25
        catalog = load_catalog()
        self.assertEqual(pricing.line_price("A-101", 4, catalog), 3 * catalog["A-101"].price)

    def test_discount_cap(self):
        pricing.DISCOUNTS["B-220"] = 0.75
        self.assertAlmostEqual(pricing.discount_for("B-220"), 0.6)


if __name__ == "__main__":
    unittest.main()
