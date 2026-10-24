import json
import unittest

from shop import config
from shop.catalog import load_catalog
from shop.orders import order_total, subtotal


class OrdersTest(unittest.TestCase):
    def test_subtotal(self):
        catalog = load_catalog()
        order = {"lines": [{"sku": "A-101", "qty": 1}, {"sku": "C-310", "qty": 2}]}
        self.assertEqual(subtotal(order, catalog), catalog["A-101"].price + 2 * catalog["C-310"].price)

    def test_total_has_tax(self):
        with open("data/sample_order.json") as handle:
            order = json.load(handle)
        net = subtotal(order)
        self.assertEqual(order_total(order), net + round(net * config.TAX_RATE))


if __name__ == "__main__":
    unittest.main()
