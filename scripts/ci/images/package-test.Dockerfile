# SPDX-FileCopyrightText: 2026 Encos
# SPDX-License-Identifier: MIT
ARG BASE_IMAGE

FROM ${BASE_IMAGE} AS deb
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        ethtool iproute2 kmod linuxptp network-manager pkexec polkitd \
    && rm -rf /var/lib/apt/lists/*

FROM ${BASE_IMAGE} AS rpm
RUN dnf install -y --setopt=install_weak_deps=False \
        NetworkManager ethtool iproute kmod linuxptp polkit \
    && dnf clean all
