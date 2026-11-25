# Relate server, pinned to v1.2.0. The binary's SHA-256 is checked against the release's published digest.
# trixie, not bookworm: relate 1.2.0 needs glibc >= 2.39
FROM debian:trixie-slim
ARG TARGETARCH
ARG RELATE_VERSION=1.2.0
ARG SHA256_amd64=03e05e7cf25eec498e328837a3b6636c7a4807410b989e4b72948f1ebc8a99a5
ARG SHA256_arm64=e73f39b2f0442b76f8a5e01194ff6ed69a8dd2637427c4f97ae9d4ae8f288859
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
# Behind a TLS-intercepting proxy or offline? Put the release asset at docker/bin/relate-linux-<arch>
# and it is used instead of the download. The checksum is verified either way.
RUN --mount=type=bind,source=docker/bin,target=/tmp/relate-bin set -eu; \
    case "$TARGETARCH" in amd64) sum="$SHA256_amd64";; arm64) sum="$SHA256_arm64";; *) echo "unsupported arch $TARGETARCH"; exit 1;; esac; \
    if [ -f "/tmp/relate-bin/relate-linux-${TARGETARCH}" ]; then \
      cp "/tmp/relate-bin/relate-linux-${TARGETARCH}" /usr/local/bin/relate; \
    else \
      curl -sSfL -o /usr/local/bin/relate \
        "https://github.com/relatedb/relate/releases/download/v${RELATE_VERSION}/relate-linux-${TARGETARCH}"; \
    fi; \
    echo "$sum  /usr/local/bin/relate" | sha256sum -c -; \
    chmod +x /usr/local/bin/relate
RUN useradd --create-home --uid 10001 relate && mkdir -p /data && chown relate /data
# The pristine seeded store. Every container start serves a fresh copy of it from /data.
COPY --chown=relate data/opsroom /seed/opsroom
COPY --chown=relate --chmod=755 docker/relate-entrypoint.sh /usr/local/bin/relate-entrypoint.sh
USER relate
ENV DO_NOT_TRACK=1
EXPOSE 7474 7687
HEALTHCHECK --interval=2s --timeout=3s --retries=30 CMD curl -s -o /dev/null --max-time 2 http://127.0.0.1:7474/ || exit 1
ENTRYPOINT ["/usr/local/bin/relate-entrypoint.sh"]
