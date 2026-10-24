"""Replay yesterday's service log and print every event, then a summary.

    python3 tools/audit.py
"""

REGIONS = ["us-east", "us-west", "eu-west", "eu-central", "ap-south"]
SERVICES = ["checkout", "catalog", "stock", "pricing", "auth", "search"]
MESSAGES = {
    "INFO": ["request served", "cache refreshed", "job finished", "connection reused", "health check ok"],
    "WARN": ["slow response", "retrying upstream", "cache miss storm", "queue depth high", "stale price served"],
    "ERROR": ["upstream timeout", "payment declined by gateway", "malformed order"],
}


def events(count=1800, seed=1024):
    state = seed
    for i in range(count):
        state = (state * 1103515245 + 12345) % (2**31)
        roll = state % 100
        level = "ERROR" if roll < 3 else "WARN" if roll < 21 else "INFO"
        state = (state * 1103515245 + 12345) % (2**31)
        region = REGIONS[state % len(REGIONS)]
        state = (state * 1103515245 + 12345) % (2**31)
        service = SERVICES[state % len(SERVICES)]
        message = MESSAGES[level][state % len(MESSAGES[level])]
        latency = 20 + state % 900
        minute, second = divmod(i * 47 % 3600, 60)
        yield f"2026-10-23T09:{minute:02d}:{second:02d}Z {level:<5} region={region} service={service} latency_ms={latency} {message}"


def main():
    counts = {}
    for line in events():
        print(line)
        level = line.split()[1]
        counts[level] = counts.get(level, 0) + 1
    print("-" * 60)
    print("summary: " + ", ".join(f"{level} {n}" for level, n in sorted(counts.items())))


if __name__ == "__main__":
    main()
