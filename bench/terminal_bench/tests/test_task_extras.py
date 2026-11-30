"""What a task gives the agent beyond its instruction: MCP servers and skills, in bottega's own form."""

import subprocess
import sys
import tempfile
import unittest
from importlib.util import find_spec
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import task_extras  # noqa: E402

# Frontmatter is YAML, read as Harbor's own environment reads it (PyYAML comes with Harbor).
needs_yaml = unittest.skipUnless(find_spec("yaml"), "PyYAML is not installed")


def scanned(*skills: tuple[str, str]) -> str:
    """What `SKILLS_SCAN` prints: a record separator, the path, then the frontmatter."""
    return "".join(f"\x1e{path}\n{front}" for path, front in skills)


@needs_yaml
class Skills(unittest.TestCase):
    def test_listed_as_pi_lists_them(self):
        catalog = task_extras.skills_catalog(
            scanned(("/s/browser/SKILL.md", 'name: agent-browser\ndescription: Open a "site" & <click>\n'))
        )
        self.assertIn("The following skills provide specialized instructions for specific tasks.", catalog)
        self.assertIn("<name>agent-browser</name>", catalog)
        self.assertIn("<description>Open a &quot;site&quot; &amp; &lt;click&gt;</description>", catalog)
        self.assertIn("<location>/s/browser/SKILL.md</location>", catalog)

    def test_a_skill_holds_what_is_below_it(self):
        # Listed deepest first, as `sort` can: the outer skill still wins.
        catalog = task_extras.skills_catalog(
            scanned(("/s/a/B/SKILL.md", "description: inner\n"), ("/s/a/SKILL.md", "description: outer\n"))
        )
        self.assertIn("<name>a</name>", catalog)
        self.assertNotIn("inner", catalog)

    def test_no_description_no_skill(self):
        self.assertEqual(task_extras.skills_catalog(scanned(("/s/x/SKILL.md", "name: x\n"))), "")

    def test_hidden_from_the_model_stays_hidden(self):
        front = "description: only by command\ndisable-model-invocation: true\n"
        self.assertEqual(task_extras.skills_catalog(scanned(("/s/x/SKILL.md", front))), "")

    def test_a_folded_description_reads_as_one_line(self):
        catalog = task_extras.skills_catalog(
            scanned(("/s/img/SKILL.md", "description: >\n  Images,\n  folded\n"))
        )
        self.assertIn("<description>Images, folded</description>", catalog)

    def test_the_scan_reads_a_real_directory(self):
        with tempfile.TemporaryDirectory() as root:
            for name, text in (
                ("a", "---\nname: alpha\ndescription: First\n---\n# body\n"),
                ("b", "no frontmatter\n"),
            ):
                (Path(root) / name).mkdir()
                (Path(root) / name / "SKILL.md").write_text(text)
            scan = subprocess.run(
                ["sh", "-c", task_extras.SKILLS_SCAN.format(dir=root)],
                capture_output=True,
                text=True,
                check=True,
            )
        catalog = task_extras.skills_catalog(scan.stdout)
        self.assertIn("<name>alpha</name>", catalog)
        self.assertIn("<description>First</description>", catalog)
        self.assertNotIn("# body", catalog)
        self.assertEqual(catalog.count("<skill>"), 1)


class McpServers(unittest.TestCase):
    def test_a_remote_server_keeps_its_transport(self):
        server = SimpleNamespace(name="playwright", transport="sse", url="http://playwright-mcp:3080/sse")
        manifest = task_extras.mcp_manifest(server)
        self.assertEqual(manifest["name"], "playwright")
        self.assertEqual(manifest["mcp"], {"type": "sse", "url": "http://playwright-mcp:3080/sse"})
        self.assertTrue(manifest["summary"])

    def test_a_local_server_is_its_command(self):
        server = SimpleNamespace(name="fs", transport="stdio", command="mcp-fs", args=["/data"])
        self.assertEqual(task_extras.mcp_manifest(server)["mcp"], {"command": "mcp-fs", "args": ["/data"]})

    @unittest.skipUnless(find_spec("harbor"), "Harbor is not installed")
    def test_bottega_says_it_takes_both(self):
        import bottega_agent

        capabilities = bottega_agent.BottegaAgent.capabilities
        self.assertTrue(capabilities.skills and capabilities.mcp_servers)


if __name__ == "__main__":
    unittest.main()
