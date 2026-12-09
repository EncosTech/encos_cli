#!/bin/sh
# SPDX-FileCopyrightText: 2026 Encos
# SPDX-License-Identifier: MIT

# 只在旧版安装包的 unit 文件仍存在时，释放其监听和残留的启动链接。
case "${1:-}" in upgrade|2) ;; *) exit 0 ;; esac
unit=encos-tsn.socket
[ -f "${DPKG_ROOT:-}/usr/lib/systemd/system/$unit" ] || exit 0
if [ -z "${DPKG_ROOT:-}" ] && systemctl show -p Version --value >/dev/null 2>&1; then
    systemctl stop "$unit" encos-tsn.service || exit 1
fi
if command -v deb-systemd-helper >/dev/null 2>&1; then
    deb-systemd-helper disable "$unit" && deb-systemd-helper purge "$unit"
else
    systemctl --root="${DPKG_ROOT:-/}" disable "$unit"
fi
