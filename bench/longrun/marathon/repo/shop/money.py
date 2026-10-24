"""Money is kept in integer cents."""


def fmt(cents: int) -> str:
    """Format cents as dollars: 1234 -> '$12.34'."""
    return f"${cents // 100}.{cents % 100}"


def to_cents(amount: str) -> int:
    """Parse a dollar amount like '12.34' into integer cents."""
    raise NotImplementedError("how to round is not decided yet")
