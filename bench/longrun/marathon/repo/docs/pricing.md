# Pricing rules

- Prices in `data/products.csv` are in dollars; everything inside the library
  is integer cents.
- A product's discount is the sum of its entry in `DISCOUNTS` and, if it is a
  promoted product, the promotion (10%).
- **No discount ever exceeds 50%**, however the parts add up. This is a legal
  requirement in two of the markets we sell in.
- Tax is applied to the discounted subtotal, at `config.TAX_RATE`.
