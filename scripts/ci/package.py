#!/usr/bin/env python3
# SPDX-FileCopyrightText: 2026 Encos
# SPDX-License-Identifier: MIT
"""Package the tested SEA and its matching installed runtime; never rebuild."""
import argparse
import hashlib
import tarfile
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess

from prepare import DRIVER

ROOT = Path(__file__).resolve().parents[2]


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b''):
            value.update(block)
    return value.hexdigest()


def checked_version(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?', value):
        raise ValueError(f'Unsupported release version: {value}')
    return value


def version(root=ROOT):
    result = checked_version(json.loads((root / 'package.json').read_text())['version'])
    if json.loads((root / 'apps/emcli/package.json').read_text())['version'] != result:
        raise ValueError('Workspace and CLI versions differ')
    return result


def install_tsn_assets(runtime_root, node_arch):
    selector = runtime_root / 'app/node_modules/@encos/encos-driver-native/node_modules/@encos'
    runtime = selector / f'encos-driver-native-linux-{node_arch}-gnu/runtime'
    plugin = runtime / 'lib/encosPlugins/libEthernetPlugin.so'
    markers = (b'ENCOS_ETHERNET_TSN_CONTROL_V1', b'ENCOS_ETHERNET_PIN_SAMPLE_V1')
    plugin_bytes = plugin.read_bytes()
    if not all(marker in plugin_bytes for marker in markers):
        raise ValueError(f'Linux installer requires the Ethernet gate and PIN plugin from Driver {DRIVER}.')
    if b'ENCOS_ETHERNET_PIN_CAPABILITY_HELPER_V1' not in plugin_bytes:
        raise ValueError('Linux installer requires a Driver build with a capability-enabled PIN clock helper.')
    clock = runtime / 'libexec/encos/EthernetPinClockExecutable'
    broker = runtime / 'lib/encosPlugins/EthernetXdpBrokerExecutable'
    clock_bytes = clock.read_bytes()
    if (clock_bytes[:4] != b'\x7fELF' or b'--authorize-ptp' not in clock_bytes or
            b'single-tx-software' not in broker.read_bytes()):
        raise ValueError('Expected the Ethernet session clock helper and gate-capable XDP broker')
    # Loading with the bundled core catches a mismatched driver ABI before installation.
    loader = """import ctypes
import sys
sdk = ctypes.CDLL(sys.argv[1], ctypes.RTLD_GLOBAL)
sdk.encos_get_version.restype = ctypes.c_char_p
print(sdk.encos_get_version().decode())
ctypes.CDLL(sys.argv[2])
"""
    loaded_version = subprocess.check_output(
        ['python3', '-I', '-c', loader, str(runtime / 'lib/libencosdriver.so.4'), str(plugin)],
        env={**os.environ, 'LD_LIBRARY_PATH': str(runtime / 'lib')}, text=True).strip()
    if loaded_version != DRIVER:
        raise ValueError(f'Expected Driver {DRIVER} in Linux package, found {loaded_version}')
    # Co-locate the helper with its broker inside the application-owned runtime.
    target = broker.with_name(clock.name)
    clock.replace(target)
    target.chmod(0o755)
    return runtime / 'lib/udev/rules.d/70-encos-ptp.rules'


def native_deb_version(name, arch):
    return subprocess.check_output(
        ['dpkg-query', '-W', '-f=${Version}', f'{name}:{arch}'], text=True).strip()


def package(local_deb=False):
    windows = platform.system() == 'Windows'
    if local_deb and platform.system() != 'Linux':
        raise ValueError('--local-deb requires a Debian-family Linux build host')
    arch = {'AMD64': 'amd64', 'x86_64': 'amd64', 'aarch64': 'arm64'}[platform.machine()]
    target = ('windows-' if windows else 'linux-') + arch
    node_arch = {'amd64': 'x64', 'arm64': 'arm64'}[arch]
    executable = f'emcli-{"win32" if windows else "linux"}-{node_arch}' + ('.exe' if windows else '')
    binary = ROOT / 'dist' / executable
    metadata = json.loads(binary.with_suffix(binary.suffix + '.json').read_text())
    if metadata['sha256'] != digest(binary) or metadata['arch'] != node_arch or metadata['platform'] != ('win32' if windows else 'linux'):
        raise ValueError('SEA executable differs from build metadata')
    release = version()
    output = ROOT / 'dist/artifacts' / (f'local-{target}' if local_deb else target)
    if local_deb:
        output = output / release
    if output.exists():
        shutil.rmtree(output)
    output.mkdir(parents=True)
    shutil.copy2(binary, output / executable)
    shutil.copy2(binary.with_suffix(binary.suffix + '.json'), output / (executable + '.json'))
    if not windows:
        work = ROOT / 'build/package' / target
        if work.exists():
            shutil.rmtree(work)
        stage = work / 'stage'
        (stage / 'usr/bin').mkdir(parents=True)
        runtime = metadata['runtime']
        archive = ROOT / 'dist' / runtime['file']
        if digest(archive) != runtime['sha256'] or runtime['assetId'] != metadata['assetId']:
            raise ValueError('Installed runtime differs from SEA build metadata')
        runtime_root = stage / 'usr/lib/emcli'
        runtime_root.mkdir(parents=True)
        with tarfile.open(archive) as bundle:
            bundle.extractall(runtime_root)
        ptp_rule = install_tsn_assets(runtime_root, node_arch)
        shutil.copy2(ROOT / 'scripts/packaging/emcli.sh', stage / 'usr/bin/emcli')
        (stage / 'usr/bin/emcli').chmod(0o755)
        rules = stage / 'etc/udev/rules.d'
        rules.mkdir(parents=True)
        shutil.copy2(ROOT / 'scripts/packaging/70-encos-cdc.rules', rules)
        vendor_rules = stage / 'usr/lib/udev/rules.d'
        vendor_rules.mkdir(parents=True)
        shutil.copy2(ptp_rule, vendor_rules / '70-emcli-ptp.rules')
        documentation = stage / 'usr/share/doc/emcli'
        documentation.mkdir(parents=True)
        shutil.copy2(ROOT / 'LICENSE', documentation / 'copyright')
        # CPack preserves source directory modes, including the umask of the
        # developer who created the runtime archive. Normalize the system tree.
        for directory, _, filenames in os.walk(stage):
            Path(directory).chmod(0o755)
            for name in filenames:
                path = Path(directory) / name
                if not path.is_symlink():
                    path.chmod(path.stat().st_mode & 0o755)
        hooks = work / 'control'
        hooks.mkdir()
        for name, source in [('postinst', 'authorize-helpers.sh'), ('preinst', 'retire-tsn-service.sh'),
                             ('postrm', 'reload-udev.sh')]:
            shutil.copy2(ROOT / 'scripts/packaging' / source, hooks / name)
            (hooks / name).chmod(0o755)
        (hooks / 'conffiles').write_text('/etc/udev/rules.d/70-encos-cdc.rules\n')
        # Tilde sorts prereleases before the final version in both dpkg and RPM.
        package_version = release.replace('-', '~', 1)
        libc = native_deb_version('libc6', arch) if local_deb else '2.28'
        libstdc = native_deb_version('libstdc++6', arch) if local_deb else '8'
        config = work / 'CPackConfig.cmake'
        config.write_text(f'''
set(CPACK_GENERATOR "{'DEB' if local_deb else 'TGZ;DEB;RPM'}")
set(CPACK_PACKAGE_NAME "emcli")
set(CPACK_PACKAGE_VERSION "{package_version}")
set(CPACK_PACKAGE_CONTACT "Encos <Sales002@encos.cn>")
set(CPACK_PACKAGE_VENDOR "Encos")
set(CPACK_PACKAGE_DESCRIPTION_SUMMARY "Encos motor CLI and terminal UI")
set(CPACK_PACKAGE_DESCRIPTION "Self-contained terminal UI and command-line motor diagnostics")
set(CPACK_PACKAGE_FILE_NAME "emcli_{release}_linux_{arch}")
set(CPACK_PACKAGE_DIRECTORY "{output}")
set(CPACK_INSTALLED_DIRECTORIES "{stage};/")
set(CPACK_INSTALL_DEFAULT_DIRECTORY_PERMISSIONS OWNER_READ OWNER_WRITE OWNER_EXECUTE GROUP_READ GROUP_EXECUTE WORLD_READ WORLD_EXECUTE)
set(CPACK_PACKAGING_INSTALL_PREFIX "/")
set(CPACK_INCLUDE_TOPLEVEL_DIRECTORY OFF)
set(CPACK_DEBIAN_PACKAGE_ARCHITECTURE "{arch}")
set(CPACK_DEBIAN_PACKAGE_DEPENDS "libc6 (>= {libc}), libstdc++6 (>= {libstdc}), libgcc-s1 | libgcc1, libcap2-bin, iproute2, systemd, polkitd | policykit-1, network-manager, linuxptp, ethtool, kmod, pkexec | policykit-1")
set(CPACK_DEBIAN_PACKAGE_CONTROL_EXTRA "{hooks}/preinst;{hooks}/postinst;{hooks}/postrm;{hooks}/conffiles")
set(CPACK_DEBIAN_PACKAGE_CONTROL_STRICT_PERMISSION TRUE)
set(CPACK_RPM_PACKAGE_ARCHITECTURE "{'x86_64' if arch == 'amd64' else 'aarch64'}")
set(CPACK_RPM_PACKAGE_RELEASE "1")
set(CPACK_RPM_PACKAGE_LICENSE "MIT")
set(CPACK_RPM_PACKAGE_AUTOREQPROV OFF)
set(CPACK_RPM_SPEC_MORE_DEFINE "%define __os_install_post %{{nil}}\\n%define _build_id_links none")
set(CPACK_RPM_PACKAGE_REQUIRES "glibc >= 2.28, libstdc++ >= 8, libgcc, libcap, iproute, systemd, polkit, NetworkManager, linuxptp, ethtool, kmod")
set(CPACK_RPM_POST_INSTALL_SCRIPT_FILE "{hooks}/postinst")
set(CPACK_RPM_PRE_INSTALL_SCRIPT_FILE "{hooks}/preinst")
set(CPACK_RPM_POST_UNINSTALL_SCRIPT_FILE "{hooks}/postrm")
set(CPACK_RPM_USER_FILELIST "%config(noreplace) /etc/udev/rules.d/70-encos-cdc.rules")
''')
        subprocess.run(['cpack', '--config', str(config)], cwd=work, check=True)
        # CPack puts temporary trees beneath the package directory.
        shutil.rmtree(output / '_CPack_Packages', ignore_errors=True)
    files = {p.name: digest(p) for p in sorted(output.iterdir())}
    manifest = {
        'schemaVersion': 1, 'target': target, 'version': release,
        'source_commit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(),
        'source_dirty': bool(subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=normal'], cwd=ROOT, text=True).strip()),
        'node': metadata['nodeVersion'], 'driver': DRIVER, 'files': files,
    }
    (output / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
    (output / 'SHA256SUMS').write_text(''.join(f'{digest(p)}  {p.name}\n' for p in sorted(output.iterdir()) if p.is_file()))
    print(f'Packaged {target}: {output}')


if __name__ == '__main__':
    os.umask(0o022)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--local-deb', action='store_true',
                        help='Build a host-native Debian package with the workspace version')
    package(parser.parse_args().local_deb)
