"""What a task can give the agent beyond its instruction, the way stock pi is given it
(harbor/agents/installed/pi.py): MCP servers and a skills directory, in bottega's own form.

A task that names either is refused before the agent starts unless the agent says it takes them
(11-30: cumulative-layout-shift, medical-claims-processing). Kept apart from `bottega_agent` so it
imports without Harbor.
"""

from __future__ import annotations

from pathlib import Path


def mcp_manifest(server) -> dict:
    """A task's MCP server as a bottega MCP app (`framework/mcp`): the same `mcpServers` entry
    pi's config gets, under an `agent-app.json` the CLI registers at start."""
    if server.transport == "stdio":
        mcp = {"command": server.command, "args": list(server.args)}
    else:
        mcp = {"type": server.transport, "url": server.url}
    return {"name": server.name, "summary": f"the task's MCP server '{server.name}'", "mcp": mcp}


def _xml(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


#: Prints every SKILL.md under a directory, each as a record separator, its path, then its
#: frontmatter. Shell and awk only: the task image is all there is to run it with.
SKILLS_SCAN = (
    "find {dir} -name SKILL.md -not -path '*/node_modules/*' 2>/dev/null | sort | while read -r f; do "
    "printf '\\036%s\\n' \"$f\"; awk 'NR==1&&/^---/{{f=1;next}} f&&/^---/{{exit}} f' \"$f\"; done"
)


def skills_catalog(scan: str) -> str:
    """pi's system-prompt list of skills (`formatSkillsForPrompt`, the wording for a reader with no
    `read` tool), built from what `SKILLS_SCAN` printed. Like pi: a directory holding SKILL.md is one
    skill and nothing below it is another; the name defaults to the directory; no description, no skill."""
    import yaml

    records = []
    for record in scan.split("\x1e")[1:]:
        path, _, front = record.partition("\n")
        if path.strip():
            records.append((path.strip(), front))
    found: list[tuple[str, str, str]] = []
    # Shallowest first, so a skill is seen before anything inside it.
    for path, front in sorted(records, key=lambda record: (record[0].count("/"), record[0])):
        if any(path.startswith(str(Path(p).parent) + "/") for p, _, _ in found):
            continue
        try:
            meta = yaml.safe_load(front) or {}
        except yaml.YAMLError:
            meta = {}
        meta = meta if isinstance(meta, dict) else {}
        description = meta.get("description")
        if not isinstance(description, str) or not description.strip():
            continue
        name = meta.get("name") if isinstance(meta.get("name"), str) else Path(path).parent.name
        if meta.get("disable-model-invocation") is True:
            continue
        found.append((path, name, description.strip()))
    if not found:
        return ""
    lines = [
        "The following skills provide specialized instructions for specific tasks.",
        "Load a skill's file when the task matches its description.",
        "Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
        "",
        "<available_skills>",
    ]
    for path, name, description in found:
        lines += [
            "  <skill>",
            f"    <name>{_xml(name)}</name>",
            f"    <description>{_xml(description)}</description>",
            f"    <location>{_xml(path)}</location>",
            "  </skill>",
        ]
    lines.append("</available_skills>")
    return "\n".join(lines) + "\n"
