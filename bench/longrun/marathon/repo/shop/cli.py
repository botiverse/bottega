"""python3 -m shop.cli total <order.json>"""

import json
import sys

from .money import fmt
from .orders import order_total


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 2 or argv[0] != "total":
        print("usage: python3 -m shop.cli total <order.json>", file=sys.stderr)
        return 2
    with open(argv[1]) as handle:
        order = json.load(handle)
    total = order_total(order)
    print(f"total: {fmt(total)}")
    print(f"average line: {fmt(total // len(order['lines']))}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
