# shop

A small order-pricing library: a product catalog, stock, discounts, tax, and
a command line that totals an order.

## Usage

```sh
python3 -m shop.cli total data/sample_order.json
python3 -m unittest discover -s tests
```

An order is a JSON file: `{"lines": [{"sku": "A-101", "qty": 2}, ...]}`.
