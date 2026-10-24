"""Replay the quarter's returns desk log and print every event, then a summary.

    python3 tools/returns_audit.py
"""

REASONS = ["damaged in transit", "wrong item", "changed mind", "late delivery", "duplicate order", "defective"]
FLAGS = ["OK", "OK", "OK", "OK", "OK", "REVIEW", "OK", "OK", "FRAUD-RISK", "OK", "OK", "OK", "REVIEW"]


def events(count=1500, seed=77):
    state = seed
    for i in range(count):
        state = (state * 1103515245 + 12345) % (2**31)
        flag = FLAGS[(state >> 8) % len(FLAGS)]
        state = (state * 1103515245 + 12345) % (2**31)
        reason = REASONS[(state >> 8) % len(REASONS)]
        state = (state * 1103515245 + 12345) % (2**31)
        order = 1 + (state >> 8) % 200
        cents = 500 + (state >> 4) % 40000
        yield f"R{i + 1:05d} order=o-{order:04d} amount={cents / 100:.2f} reason='{reason}' flag={flag}"


def main():
    total = 0
    count = 0
    for line in events():
        print(line)
        count += 1
        total += float(line.split("amount=")[1].split()[0])
    print("-" * 60)
    print(f"summary: {count} returns, {total:.2f} refunded")


if __name__ == "__main__":
    main()
