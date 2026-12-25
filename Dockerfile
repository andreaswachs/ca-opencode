# ca-opencode: kagent BYO adapter wrapping the OpenCode harness.
#
# Base: oven/bun (Bun 1.4.x) on debian bookworm, ARM64 (the homelab cluster is
# aarch64). The OpenCode binary ships as a static musl-ish tarball per
# platform; the linux-arm64 release asset runs on debian via its bundled
# runtime. No Node/JS toolchain needed beyond the adapter's own Bun process.
#
# Build (arm64-only cluster):
#   docker buildx build --platform linux/arm64 -t ghcr.io/andreaswachs/ca-opencode:latest --push .
FROM oven/bun:1.4-debian AS adapter

WORKDIR /app
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile
COPY src/ src/
COPY proto/ proto/

FROM oven/bun:1.4-debian

ENV OPENCODE_DATA_ROOT=/data \
    KAGENT_CONFIG_DIR=/config \
    NODE_ENV=production

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates curl xz-utils \
 && rm -rf /var/lib/apt/lists/*

# OpenCode binary (linux-arm64 release tarball, pinned version).
ARG OPENCODE_VERSION=v2.6.7
RUN mkdir -p /tmp/oc && curl -sSL \
      -o /tmp/oc/opencode.tar.gz \
      "https://github.com/sst/opencode/releases/download/${OPENCODE_VERSION}/opencode-linux-arm64.tar.gz" \
 && tar -xzf /tmp/oc/opencode.tar.gz -C /tmp/oc \
 && find /tmp/oc -name opencode -type f -exec install -m 0755 {} /usr/local/bin/opencode \; \
 && rm -rf /tmp/oc \
 && test -x /usr/local/bin/opencode \
 && opencode --version

WORKDIR /app
COPY --from=adapter /app/node_modules/ node_modules/
COPY --from=adapter /app/package.json ./
COPY --from=adapter /app/src/ src/
COPY --from=adapter /app/proto/ proto/

# kagent mounts the durable volume at /data; the gVisor sandbox runs the
# container command directly. /data holds OpenCode's SQLite session DB
# (XDG_DATA_HOME) so sessions survive actor suspend/resume.
RUN mkdir -p /data /config /tmp/opencode-state /tmp/opencode-cache

# gRPC A2A on :80, readiness on :8081 — kagent probes /readyz on 8081 and
# dials the agent on :80 over gRPC.
EXPOSE 80 8081

ENTRYPOINT ["bun", "run", "src/index.ts"]
