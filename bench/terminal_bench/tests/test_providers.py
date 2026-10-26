"""The registry: a reference names a provider, and everything a run needs follows from it."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import providers  # noqa: E402


class References(unittest.TestCase):
    def test_a_reference_names_its_provider(self):
        provider, model = providers.split("cerebras/qwen-3.8-27b")
        self.assertEqual((provider.id, model), ("cerebras", "qwen-3.8-27b"))

    def test_a_reference_typed_today_must_name_a_provider(self):
        with self.assertRaises(ValueError):
            providers.parse("deepseek/deepseek-v4.1-flash")
        self.assertEqual(
            providers.parse("openrouter/deepseek/deepseek-v4.1-flash")[1], "deepseek/deepseek-v4.1-flash"
        )

    def test_a_bare_name_is_openrouters(self):
        # The past: every model was an OpenRouter name and nothing said so.
        provider, model = providers.split("deepseek/deepseek-v4.1-flash")
        self.assertEqual((provider.id, model), ("openrouter", "deepseek/deepseek-v4.1-flash"))
        provider, model = providers.split("openrouter/deepseek/deepseek-v4.1-flash")
        self.assertEqual((provider.id, model), ("openrouter", "deepseek/deepseek-v4.1-flash"))


class PerHarness(unittest.TestCase):
    def test_pi_and_bottega_take_the_reference(self):
        self.assertEqual(providers.harness_model("pi", "cerebras/qwen-3.8-27b"), "cerebras/qwen-3.8-27b")
        self.assertEqual(
            providers.harness_model("bottega", "deepseek/deepseek-v4.1-flash"),
            "openrouter/deepseek/deepseek-v4.1-flash",
        )

    def test_claude_code_is_told_what_its_endpoint_knows(self):
        # OpenRouter serves the messages API: the provider's own name, at its base.
        self.assertEqual(
            providers.harness_model("claude-code", "openrouter/deepseek/deepseek-v4.1-flash"),
            "deepseek/deepseek-v4.1-flash",
        )
        env = providers.harness_env(
            "claude-code", "openrouter/deepseek/deepseek-v4.1-flash", {"OPENROUTER_API_KEY": "k"}
        )
        self.assertEqual(env, {"ANTHROPIC_BASE_URL": "https://openrouter.ai/api", "ANTHROPIC_API_KEY": "k"})
        # Cerebras does not: the full reference, at the proxy, with the proxy's key.
        self.assertEqual(
            providers.harness_model("claude-code", "cerebras/qwen-3.8-27b"), "cerebras/qwen-3.8-27b"
        )
        env = providers.harness_env("claude-code", "cerebras/qwen-3.8-27b", {"MESSAGES_PROXY_KEY": "p"})
        self.assertEqual(env["ANTHROPIC_BASE_URL"], providers.PROXY_IN_CONTAINER)
        self.assertEqual(env["ANTHROPIC_API_KEY"], "p")

    def test_catalog_entries_only_for_a_model_the_catalogs_lack(self):
        self.assertIsNone(providers.bottega_settings("openrouter/deepseek/deepseek-v4.1-flash"))
        settings = providers.bottega_settings("cerebras/qwen-3.8-27b")
        entry = settings["endpoints"][0]
        self.assertEqual((entry["id"], entry["baseUrl"]), ("cerebras", "https://api.cerebras.ai/v1"))
        self.assertEqual(
            entry["models"][0],
            {"id": "qwen-3.8-27b", "context": 131072, "reasoning": False, "maxTokens": 40960},
        )
        pi = providers.pi_models("cerebras/qwen-3.8-27b")["providers"]["cerebras"]
        self.assertEqual(pi["apiKey"], "$CEREBRAS_API_KEY")
        self.assertEqual(pi["models"][0]["cost"]["cacheRead"], 0.99)

    def test_a_routed_model_carries_its_route_to_every_harness(self):
        route = {"order": ["deepinfra/fp8"], "allow_fallbacks": False}
        self.assertEqual(providers.routing("openrouter/deepseek/deepseek-v4.1-flash"), route)
        self.assertEqual(providers.routing("deepseek/deepseek-v4.1-flash"), route, "the provider is optional")
        self.assertIsNone(providers.routing("cerebras/qwen-3.8-27b"))
        # pi knows the model already: only the route goes on top of its entry.
        pi = providers.pi_models("openrouter/deepseek/deepseek-v4.1-flash")["providers"]["openrouter"]
        override = {"compat": {"openRouterRouting": route}, "maxTokens": 32768}
        self.assertEqual(
            pi,
            {"modelOverrides": {"deepseek/deepseek-v4.1-flash": override}},
            "and asks for no more output than the pinned provider serves",
        )


class Records(unittest.TestCase):
    def test_a_trial_record_names_its_reference(self):
        self.assertEqual(
            providers.of_record({"name": "qwen-3.8-27b", "provider": "cerebras"}), "cerebras/qwen-3.8-27b"
        )
        self.assertEqual(
            providers.of_record({"name": "deepseek/deepseek-v4.1-flash", "provider": "openrouter"}),
            "openrouter/deepseek/deepseek-v4.1-flash",
        )
        # Claude Code reports `anthropic` for any base URL; the name it was given is the reference.
        self.assertEqual(
            providers.of_record({"name": "cerebras/qwen-3.8-27b", "provider": "anthropic"}),
            "cerebras/qwen-3.8-27b",
        )
        self.assertEqual(
            providers.of_record({"name": "deepseek/deepseek-v4.1-flash", "provider": "anthropic"}),
            "deepseek/deepseek-v4.1-flash",
        )
        self.assertEqual(providers.of_record(None), "")


class Prices(unittest.TestCase):
    def test_cached_input_is_the_providers_rule(self):
        # 1M fresh + 1M cached + 1M out: OpenRouter reads cache at a tenth, Cerebras at full rate.
        self.assertAlmostEqual(
            providers.list_cost("openrouter/anthropic/claude-haiku-4.5", 2_000_000, 1_000_000, 1_000_000),
            1.0 + 0.1 + 5.0,
        )
        # A model's own cache price wins: DeepSeek's is the provider it is pinned to.
        self.assertAlmostEqual(
            providers.list_cost("openrouter/deepseek/deepseek-v4.1-flash", 2_000_000, 1_000_000, 1_000_000),
            0.14 + 0.0042 + 0.42,
        )
        self.assertAlmostEqual(
            providers.list_cost("cerebras/qwen-3.8-27b", 2_000_000, 1_000_000, 1_000_000), 0.99 + 0.99 + 1.49
        )
        self.assertIsNone(providers.list_cost("cerebras/nothing", 1, 1, 0))

    def test_the_card_carries_the_cache_write_rate(self):
        self.assertEqual(
            providers.card("anthropic/claude-opus-5"),
            {"fresh": 5.0, "cache_read": 0.5, "cache_write": 6.25, "output": 25.0},
        )


class TheProxy(unittest.TestCase):
    def test_lists_every_proxied_model_under_its_reference(self):
        text = providers.litellm_config()
        self.assertIn("model_name: cerebras/qwen-3.8-27b", text)
        self.assertIn("api_key: os.environ/CEREBRAS_API_KEY", text)
        self.assertNotIn("openrouter", text)
        self.assertTrue(providers.strict("cerebras/qwen-3.8-27b"))
        self.assertFalse(providers.strict("deepseek/deepseek-v4.1-flash"))

    def test_the_firewall_gets_every_host(self):
        self.assertEqual(sorted(providers.hosts()), ["api.cerebras.ai", "openrouter.ai"])


if __name__ == "__main__":
    unittest.main()
