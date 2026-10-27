# The box a dogfood session's agent works in: its shell, the project's clone,
# and the tools a small development or research task reaches for. Node is
# mounted from the host machine's cache, the repository read-only.
FROM python:3.13-slim
RUN apt-get update && apt-get install -y --no-install-recommends git curl ripgrep ca-certificates procps \
	&& rm -rf /var/lib/apt/lists/*
# pnpm is the mounted node's corepack, at the version the project names. The
# mount is read-only, so `corepack enable` cannot put it there, and a shim the
# agent writes for itself is gone when the container is made again. Corepack
# asks nothing and never pins a version into the project's package.json.
RUN printf '#!/bin/sh\nexec /opt/node/bin/corepack pnpm "$@"\n' > /usr/local/bin/pnpm && chmod +x /usr/local/bin/pnpm
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_ENABLE_AUTO_PIN=0
