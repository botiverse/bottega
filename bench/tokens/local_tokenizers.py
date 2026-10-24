# /// script
# requires-python = ">=3.12"
# dependencies = ["tiktoken", "tokenizers", "httpx[socks]"]
# ///
"""Would a local tokenizer do better than the learned ratio?

Counts the exact text of recorded requests (`requests.ts`) with o200k and
DeepSeek V3's tokenizer, and prints what the provider counted per token of
each, by family. A tokenizer that matched its provider would print 1.000 with
no spread. The first run downloads DeepSeek's tokenizer from Hugging Face.

    node bench/tokens/requests.ts bench/tasks/.runs > requests.jsonl
    uv run bench/tokens/local_tokenizers.py requests.jsonl
"""

import json
import statistics
import sys

import tiktoken
from tokenizers import Tokenizer

FAMILIES = {
    "anthropic": "claude",
    "deepseek": "deepseek",
    "openai": "gpt",
    "moonshot": "kimi",
}


def family(model: str) -> str:
    return next((name for key, name in FAMILIES.items() if key in model), "other")


def main(path: str) -> None:
    with open(path) as lines:
        rows = [json.loads(line) for line in lines]
    o200k = tiktoken.get_encoding("o200k_base")
    deepseek = Tokenizer.from_pretrained("deepseek-ai/DeepSeek-V3")
    counters = {
        "chars/4": lambda text: len(text) / 4,
        "o200k": lambda text: len(o200k.encode(text, disallowed_special=())),
        "deepseek-v3": lambda text: len(deepseek.encode(text).ids),
    }
    for name in ("claude", "deepseek", "gpt", "kimi"):
        requests = [row for row in rows if family(row["model"]) == name]
        if not requests:
            continue
        print(f"{name}: {len(requests)} requests")
        for counter, count in counters.items():
            ratios = [
                row["counted"]
                / sum(count(row[part]) for part in ("system", "tools", "screen"))
                for row in requests
            ]
            print(
                f"  counted per {counter:<12} median {statistics.median(ratios):.3f}"
                f"  range {min(ratios):.3f}–{max(ratios):.3f}"
            )


if __name__ == "__main__":
    main(sys.argv[1])
