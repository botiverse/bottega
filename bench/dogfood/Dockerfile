# The box a dogfood session's agent works in: its shell, the project's clone,
# and the tools a small development or research task reaches for. Node is
# mounted from the host machine's cache, the repository read-only.
FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends git curl ripgrep ca-certificates procps \
	&& rm -rf /var/lib/apt/lists/*
