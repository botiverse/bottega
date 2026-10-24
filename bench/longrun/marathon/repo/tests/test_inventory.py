import unittest

from shop.inventory import Inventory


class InventoryTest(unittest.TestCase):
    def test_add(self):
        inventory = Inventory()
        inventory.add("A-101", 3)
        inventory.add("A-101", 2)
        self.assertEqual(inventory.total_units(), 5)

    def test_remove(self):
        inventory = Inventory()
        inventory.add("A-101", 3)
        inventory.remove("A-101", 1)
        self.assertEqual(inventory.total_units(), 2)

    def test_from_csv(self):
        inventory = Inventory.from_csv("data/stock.csv")
        self.assertGreater(inventory.total_units(), 0)


if __name__ == "__main__":
    unittest.main()
