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

# A clock a host can set back, for everything started after it is set: a bench that plays a day on that day's own
# date writes the offset in seconds to /etc/clock.offset and names the library in /etc/ld.so.preload. It is
# libfaketime with its two traces taken out: the library exports FAKETIME_SHARED to every child, which an agent
# that types `env` reads, and it reads /etc/faketimerc. Built from Debian's source, since a container here cannot
# reach GitHub. Nothing loads it unless /etc/ld.so.preload names it, so a box that is never told the time runs as
# before.
RUN sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources \
	&& apt-get update && apt-get install -y --no-install-recommends gcc make libc6-dev dpkg-dev \
	&& cd /tmp && apt-get source libfaketime && cd faketime-* \
	&& sed -i 's|tmp_env = getenv("FAKETIME_DISABLE_SHM");|tmp_env = "1";|; s|"/etc/faketimerc"|"/etc/clock.offset"|' src/libfaketime.c \
	&& make -C src libfaketime.so.1 && install -m 644 src/libfaketime.so.1 /usr/local/lib/libclock.so.1 \
	&& cd / && rm -rf /tmp/faketime* /tmp/*.dsc /tmp/*.tar.* \
	&& apt-get purge -y gcc make libc6-dev dpkg-dev && apt-get autoremove -y && rm -rf /var/lib/apt/lists/* \
	&& sed -i 's/^Types: deb deb-src$/Types: deb/' /etc/apt/sources.list.d/debian.sources

# A database's own client: a session whose work is in a database asks it the way anyone would.
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client \
	&& rm -rf /var/lib/apt/lists/*

# An account for the agent's own commands, and a place only the box's root enters. A sealed box runs the agent's
# commands as that account and mounts the harness's state and source under that place (`df.ts`): a bind mount
# keeps no permissions of its own here, so what closes it is this folder above it, on the box's own disk.
RUN useradd --create-home --uid 1000 --shell /bin/bash work \
	&& mkdir -m 700 /var/lib/bottega && mkdir -p /work && chown work:work /work

# What the image's own making logged, with its dates: a box told another day's date has no packages installed
# after it.
RUN rm -rf /var/log/apt /var/log/dpkg.log /var/log/alternatives.log
