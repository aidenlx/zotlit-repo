FROM node:26-trixie-slim@sha256:e6bedef217677b276c591795e169840edd9096dbf13f29df8ef8d1856b8820bc

# The snapshot pins both the requested packages and their dependencies.
# Bootstrap HTTPS from Node's CA bundle until Debian installs its trust store.
RUN node -p 'require("node:tls").rootCertificates.join("\n")' > /tmp/snapshot-ca.pem \
    && printf '%s\n' 'Acquire::https::CAInfo "/tmp/snapshot-ca.pem";' > /etc/apt/apt.conf.d/99snapshot-ca \
    && rm /etc/apt/sources.list.d/debian.sources \
    && printf '%s\n' 'deb [check-valid-until=no] https://snapshot.debian.org/archive/debian/20261112T000000Z/ trixie main' > /etc/apt/sources.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        dbus-x11 \
        ffmpeg \
        fonts-dejavu-core \
        fonts-liberation \
        git \
        herbstluftwm \
        libasound2t64 \
        libdbus-glib-1-2 \
        libgbm1 \
        libglib2.0-bin \
        libgtk-3-0t64 \
        libnss3 \
        libxt6t64 \
        lsof \
        scrot \
        x11-apps \
        x11-utils \
        x11vnc \
        xdotool \
        xvfb \
        xz-utils \
    && rm -rf /var/lib/apt/lists/* /tmp/snapshot-ca.pem /etc/apt/apt.conf.d/99snapshot-ca

ARG TARGETARCH
ARG OBSIDIAN_VERSION
RUN set -eu; \
    case "$TARGETARCH" in \
      arm64) suffix=-arm64; sha=acc219e57e2630c4936e7655126572b62167ea02c2e66f8c25c948ad072b4e70 ;; \
      amd64) suffix=; sha=09074f0635ecf366307d808d0fec06c01a87a0bcc66da6d34126ceece0eb8519 ;; \
    esac; \
    base="https://github.com/obsidianmd/obsidian-releases/releases/download/v${OBSIDIAN_VERSION}"; \
    curl --fail --silent --show-error --location --retry 3 "$base/obsidian-${OBSIDIAN_VERSION}${suffix}.tar.gz" -o /tmp/installer.tar.gz; \
    echo "$sha  /tmp/installer.tar.gz" | sha256sum -c -; \
    mkdir /opt/obsidian; \
    tar -xzf /tmp/installer.tar.gz -C /opt/obsidian --strip-components=1; \
    rm /tmp/installer.tar.gz

# The installer carries this release's app. Verify the app separately.
RUN echo '42bf7f34782752f159d63c17ac6bac4ad01dd55709578f9879f76f8295abb2eb  /opt/obsidian/resources/obsidian.asar' | sha256sum -c -

ARG ZOTERO_VERSION
RUN set -eu; \
    case "$TARGETARCH" in \
      arm64) target=arm64 ;; \
      amd64) target=x86_64 ;; \
    esac; \
    case "$ZOTERO_VERSION-$TARGETARCH" in \
      10.0.8-arm64) sha=395ae276330049dc9fa8bad3a40fe9625c52b85054d1b787db83f35314152da6 ;; \
      10.0.8-amd64) sha=a704cfd49f5de65507910e0cada4acf72097572201b3576583f0a92a32c1032b ;; \
      11.0-arm64) sha=fd763bd8bcd2fef1289f6ad770792821cb05a370f45027eba612db40d5f3af5b ;; \
      11.0-amd64) sha=b701b3a1c2350098211724a87dc39dcb15e37046ae818b5ff7010d7b545407ba ;; \
    esac; \
    curl --fail --silent --show-error --location --retry 3 "https://download.zotero.org/client/release/${ZOTERO_VERSION}/Zotero-${ZOTERO_VERSION}_linux-${target}.tar.xz" -o /tmp/zotero.tar.xz; \
    echo "$sha  /tmp/zotero.tar.xz" | sha256sum -c -; \
    mkdir /opt/zotero; \
    tar -xJf /tmp/zotero.tar.xz -C /opt/zotero --strip-components=1; \
    rm /tmp/zotero.tar.xz
ENV ZOTERO_APP=/opt/zotero

ARG BETTER_BIBTEX_URL
ARG BETTER_BIBTEX_SHA256
RUN set -eu; \
    curl --fail --silent --show-error --location --retry 3 "$BETTER_BIBTEX_URL" -o /opt/better-bibtex.xpi; \
    echo "$BETTER_BIBTEX_SHA256  /opt/better-bibtex.xpi" | sha256sum -c -
ENV BETTER_BIBTEX_XPI=/opt/better-bibtex.xpi

ARG PNPM_VERSION
RUN --mount=type=cache,target=/root/.npm npm install --global "pnpm@${PNPM_VERSION}"
RUN install -d -o node -g node -m 0775 /workspace /workspace/worktree /pnpm-store

USER node
WORKDIR /workspace/worktree
# HOME is new in each container. On the store volume, pnpm keeps the registry metadata (76 MB) that its release-age check reads.
ENV HOME=/tmp/run-home \
    pnpm_config_cache_dir=/pnpm-store/cache \
    XDG_RUNTIME_DIR=/tmp/run-runtime \
    XDG_CONFIG_HOME=/tmp/run-home/.config \
    DISPLAY=:99 \
    LIBGL_ALWAYS_SOFTWARE=1
COPY --chmod=755 entry.sh /opt/run-e2e
ENTRYPOINT ["/opt/run-e2e"]
