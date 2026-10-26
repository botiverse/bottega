"""The providers a run can reach, from `providers.toml`, and what each part of a run derives from it.

A model is `provider/model`. The first segment picks the provider: its host for the
firewall, its key for the harness, its base URL for the catalogs that have no entry
for the model, whether Claude Code can reach it directly or needs the messages proxy,
and the price every trial is billed at. Nothing else in this directory knows a
provider by name.

Two facts about how the harnesses are configured are policy, not data, and live here
so they are said once:

- No arm sends thinking controls. The model thinks as the provider defaults, and the
  same for every harness — so the catalog entries generated for bottega and pi say
  `reasoning: false`, which to them means "send nothing about thinking".
- Claude Code speaks only the Anthropic messages API. A provider that serves it is
  reached directly; any other is reached through the proxy on the host, which the
  containers see as `host.docker.internal`.

    python providers.py hosts          # what the firewall allows, one per line
    python providers.py litellm        # the proxy's configuration
    python providers.py route <model>  # the provider preferences its requests carry, if any
"""

from __future__ import annotations

import json
import sys
import tomllib
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path

REGISTRY = Path(__file__).resolve().parent / "providers.toml"

PROXY_PORT = 4000
PROXY_ON_HOST = f"http://127.0.0.1:{PROXY_PORT}"
PROXY_IN_CONTAINER = f"http://host.docker.internal:{PROXY_PORT}"
PROXY_KEY_VAR = "MESSAGES_PROXY_KEY"

#: The past, when every model was an OpenRouter name and nothing said so. A
#: reference whose first segment is no provider is read as one of those.
LEGACY_PROVIDER = "openrouter"


@dataclass(frozen=True)
class Model:
    id: str
    input: float
    output: float
    cache_read: float
    cache_write: float
    context: int | None = None
    max_output: int | None = None
    #: OpenRouter's provider preferences every request carries, pinning one provider.
    route: dict | None = None

    @property
    def described(self) -> bool:
        """Whether the registry says enough for a catalog entry: the window, at least."""
        return self.context is not None


@dataclass(frozen=True)
class Provider:
    id: str
    name: str
    host: str
    base_url: str
    key: str
    messages_api: str | None = None
    strict: bool = False
    cached_input: float = 1.0
    tokens_per_minute: int | None = None
    models: dict[str, Model] = field(default_factory=dict)

    @property
    def proxied(self) -> bool:
        """Whether Claude Code reaches this provider through the messages proxy."""
        return self.messages_api is None


@cache
def providers() -> dict[str, Provider]:
    with REGISTRY.open("rb") as f:
        raw = tomllib.load(f)
    out: dict[str, Provider] = {}
    for pid, table in raw.items():
        cached = float(table.get("cached_input", 1.0))
        models = {}
        for mid, m in (table.get("models") or {}).items():
            models[mid] = Model(
                id=mid,
                input=float(m["input"]),
                output=float(m["output"]),
                cache_read=float(m.get("cache_read", m["input"] * cached)),
                cache_write=float(m.get("cache_write", m["input"])),
                context=m.get("context"),
                max_output=m.get("max_output"),
                route=m.get("route"),
            )
        out[pid] = Provider(
            id=pid,
            name=table.get("name", pid),
            host=table["host"],
            base_url=table["base_url"],
            key=table["key"],
            messages_api=table.get("messages_api"),
            strict=bool(table.get("strict", False)),
            cached_input=cached,
            tokens_per_minute=table.get("tokens_per_minute"),
            models=models,
        )
    return out


def split(ref: str) -> tuple[Provider, str]:
    """`cerebras/qwen-3.8-27b` → (Cerebras, `qwen-3.8-27b`). A first segment that is no
    provider means the reference is from before providers were named: OpenRouter's."""
    head, _, rest = ref.partition("/")
    known = providers()
    if head in known and rest:
        return known[head], rest
    return known[LEGACY_PROVIDER], ref


def parse(ref: str) -> tuple[Provider, str]:
    """`split`, for a reference typed today: the first segment must name a provider."""
    head, _, rest = ref.partition("/")
    known = providers()
    if head not in known or not rest:
        raise ValueError(f"'{ref}' names no provider — `provider/model`, with one of: {', '.join(known)}")
    return known[head], rest


def of_record(info: dict | None) -> str:
    """The reference a trial's `agent_info.model_info` names. Harbor records the
    provider and the name apart; joined when the provider is one of ours, else the
    name alone — which Claude Code's adapter, reporting `anthropic` for whatever base
    URL it was given, already spells as the full reference or as the legacy bare name."""
    info = info or {}
    name = str(info.get("name") or "")
    provider = str(info.get("provider") or "")
    if provider in providers() and name and not name.startswith(provider + "/"):
        return f"{provider}/{name}"
    return name


def model_of(ref: str) -> Model | None:
    """The registry's entry for a model, or None when it lists no such model."""
    provider, mid = split(ref)
    return provider.models.get(mid)


def key_vars() -> list[str]:
    """Every environment variable a run may need a secret from."""
    return [p.key for p in providers().values()] + [PROXY_KEY_VAR]


def hosts() -> list[str]:
    return [p.host for p in providers().values()]


# ─────────────────────────────── per harness ────────────────────────────────


def harness_model(harness: str, ref: str) -> str:
    """`--model` in the spelling this harness's adapter parses.

    pi and bottega split a leading `provider/` off to pick a key and a client, so they
    take the reference as it is. Claude Code wants the name the endpoint it is
    pointed at knows: the provider's own for a provider that serves the messages
    API, and the full reference for the proxy, which lists models under it — so
    every arm's trajectory records the same model string.
    """
    provider, mid = split(ref)
    if harness != "claude-code":
        return f"{provider.id}/{mid}"
    return mid if not provider.proxied else f"{provider.id}/{mid}"


def harness_env(harness: str, ref: str, keys: dict[str, str]) -> dict[str, str]:
    """What the harness needs in its environment to reach the model, beyond the keys."""
    if harness != "claude-code":
        return {}
    provider, _ = split(ref)
    if provider.proxied:
        return {
            "ANTHROPIC_BASE_URL": PROXY_IN_CONTAINER,
            "ANTHROPIC_API_KEY": keys.get(PROXY_KEY_VAR, "proxy"),
        }
    if not keys.get(provider.key):
        return {}
    return {"ANTHROPIC_BASE_URL": provider.messages_api or "", "ANTHROPIC_API_KEY": keys[provider.key]}


def routing(ref: str) -> dict | None:
    """The provider preferences a model's requests carry (`route` in the registry), or None."""
    model = model_of(ref)
    return model.route if model else None


def bottega_settings(ref: str) -> dict | None:
    """bottega's `settings.json` for a model its catalogs do not describe: an endpoint entry
    that extends the provider pi already ships. None when the catalogs suffice."""
    provider, mid = split(ref)
    model = provider.models.get(mid)
    if not model or not model.described:
        return None
    entry = {"id": mid, "context": model.context, "reasoning": False}
    if model.max_output:
        entry["maxTokens"] = model.max_output
    return {
        "endpoints": [
            {
                "id": provider.id,
                "name": provider.name,
                "api": "openai-completions",
                "baseUrl": provider.base_url,
                "models": [entry],
            }
        ],
        "services": {},
        "defaults": {},
    }


def pi_models(ref: str) -> dict | None:
    """pi's `models.json` for the same model, in pi's dialect: merged into its built-in
    provider of that name, or defining the provider when pi has none."""
    provider, mid = split(ref)
    model = provider.models.get(mid)
    if model and model.route and not model.described:
        # A model pi knows: only the route goes on top of its own entry, and the
        # output limit the pinned provider serves.
        override = {"compat": {"openRouterRouting": model.route}}
        if model.max_output:
            override["maxTokens"] = model.max_output
        overrides = {mid: override}
        return {"providers": {provider.id: {"modelOverrides": overrides}}}
    if not model or not model.described:
        return None
    entry = {
        "id": mid,
        "reasoning": False,
        "contextWindow": model.context,
        "cost": {
            "input": model.input,
            "output": model.output,
            "cacheRead": model.cache_read,
            "cacheWrite": model.cache_write,
        },
    }
    if model.max_output:
        entry["maxTokens"] = model.max_output
    if model.route:
        entry["compat"] = {"openRouterRouting": model.route}
    return {
        "providers": {
            provider.id: {
                "baseUrl": provider.base_url,
                "apiKey": f"${provider.key}",
                "api": "openai-completions",
                "models": [entry],
            }
        }
    }


# ─────────────────────────────── the proxy ────────────────────────────────


def proxied_refs() -> list[str]:
    """Every model Claude Code reaches through the proxy."""
    return [f"{p.id}/{mid}" for p in providers().values() if p.proxied for mid in p.models]


def litellm_config() -> str:
    """The proxy's configuration: one entry per proxied model, named by its reference,
    keyed by the provider's variable; the hooks beside it for the strict providers."""
    lines = ["# Generated by providers.py — edit providers.toml instead.", "model_list:"]
    for ref in proxied_refs():
        provider, _ = split(ref)
        lines += [
            f"  - model_name: {ref}",
            "    litellm_params:",
            f"      model: {ref}",
            f"      api_key: os.environ/{provider.key}",
        ]
    lines += [
        "litellm_settings:",
        "  drop_params: true",
        "  callbacks: proxy_hooks.proxy_handler_instance",
        "general_settings:",
        f"  master_key: os.environ/{PROXY_KEY_VAR}",
        "",
    ]
    return "\n".join(lines)


def strict(ref: str) -> bool:
    """Whether the provider behind a reference refuses fields it does not know."""
    provider, _ = split(ref)
    return provider.strict


# ─────────────────────────────── prices ────────────────────────────────


def list_cost(
    ref: str, input_tokens: int | None, output_tokens: int | None, cache_tokens: int | None
) -> float | None:
    """Dollars at list for a trial's tokens, or None for a model the registry does not price."""
    model = model_of(ref)
    if not model or input_tokens is None:
        return None
    cache = min(cache_tokens or 0, input_tokens)
    return (
        (input_tokens - cache) * model.input + cache * model.cache_read + (output_tokens or 0) * model.output
    ) / 1e6


def card(ref: str) -> dict[str, float] | None:
    """The four rates `trials.cost_of` bills by, for a model the registry prices."""
    model = model_of(ref)
    if not model:
        return None
    return {
        "fresh": model.input,
        "cache_read": model.cache_read,
        "cache_write": model.cache_write,
        "output": model.output,
    }


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else ""
    if what == "hosts":
        print("\n".join(hosts()))
    elif what == "litellm":
        print(litellm_config(), end="")
    elif what == "proxied":
        print("\n".join(proxied_refs()))
    elif what == "bottega-settings":
        print(json.dumps(bottega_settings(sys.argv[2]), indent=2))
    elif what == "pi-models":
        print(json.dumps(pi_models(sys.argv[2]), indent=2))
    elif what == "route":
        # Empty when the model has none, so a shell can test it.
        route = routing(sys.argv[2])
        print(json.dumps(route, separators=(",", ":")) if route else "")
    else:
        sys.exit(__doc__)
