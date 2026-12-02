# 開発用のコンテナ（docs/architecture.md の 14章の「開発環境」）。Web（Node 24）と、車両側のテスト（Python 3.10 の pytest・mutmut）を動かす。
# ROS 2 の開発コンテナ（リポジトリの直下の Dockerfile と docker-compose.yml の ros2_dev）とは別物。ROS は入っていない
# Python は CI（python:3.10-slim）と ROS 2 Humble に合わせて 3.10
FROM mcr.microsoft.com/devcontainers/python:1-3.10-bookworm

# Node 24（CI の setup-node と同じメジャー版）。公式のイメージから本体と npm だけを写す
COPY --from=node:24-bookworm-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:24-bookworm-slim /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN printf '#!/bin/sh\nexec node /usr/local/lib/node_modules/npm/bin/npm-cli.js "$@"\n' > /usr/local/bin/npm \
    && printf '#!/bin/sh\nexec node /usr/local/lib/node_modules/npm/bin/npx-cli.js "$@"\n' > /usr/local/bin/npx \
    && chmod 755 /usr/local/bin/npm /usr/local/bin/npx

# 車両側のテストと変異テストのライブラリ（CI と同じ版。ci/ の requirements を使う）
COPY ci/requirements-ros-test.txt ci/requirements-mutation.txt /tmp/ci/
RUN pip install --disable-pip-version-check --no-cache-dir -r /tmp/ci/requirements-mutation.txt \
    && rm -rf /tmp/ci
