// SPDX-License-Identifier: MIT

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NativeBenchOptions } from '@encos/emcli-native'
import type { ParsedArgs } from './args.js'

type NativeTiming = NonNullable<NativeBenchOptions['timing']>
export type EthernetTsn = NonNullable<NativeTiming['tsn']>

const gateParameters = ['tsn-period-us', 'tsn-window-percent', 'tsn-guard-us', 'tsn-phase-us'] as const
export const TSN_FLAGS = ['tsn', ...gateParameters] as const
const timingFlags = [...TSN_FLAGS, 'pin-sample-every'] as const

export function ethernetTsn(args: Pick<ParsedArgs,'flags'>, adapterTypes: readonly string[]): EthernetTsn | undefined {
  if (!timingFlags.some(name => args.flags.has(name))) return undefined
  if (adapterTypes.length === 0 || adapterTypes.some(type => type !== 'Ethernet'))
    throw new Error('TSN 和 PIN 选项要求所有目标都是 Ethernet 适配器')

  const cfg: EthernetTsn = {}
  function integer(name: string, raw: string | true, min: number, max: number): number {
    const n = Number(raw)
    if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max)
      throw new Error(`--${name} 需要 ${min}..${max} 的整数`)
    return n
  }
  for (const name of timingFlags) {
    const raw = args.flags.get(name)
    if (raw === undefined) continue
    switch (name) {
      case 'tsn':
        if (raw !== 'on' && raw !== 'off') throw new Error(`--${name} 需要 on 或 off`)
        cfg.enabled = raw === 'on'
        break
      case 'tsn-period-us': cfg.period_us = integer(name, raw, 1, 1_000_000); break
      case 'tsn-window-percent': {
        if (typeof raw !== 'string' || !/^\d+(\.\d{1,2})?$/.test(raw))
          throw new Error('--tsn-window-percent 需要百分数，最多两位小数')
        const [whole, fraction = ''] = raw.split('.')
        cfg.motor_window_bp = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
        if (cfg.motor_window_bp < 1 || cfg.motor_window_bp > 9999)
          throw new Error('--tsn-window-percent 范围为 0.01..99.99')
        break
      }
      case 'tsn-guard-us': cfg.guard_us = integer(name, raw, 0, 1_000_000); break
      case 'tsn-phase-us': if (raw !== 'auto') cfg.phase_us = integer(name, raw, 0, 999_999); break
      case 'pin-sample-every': cfg.sample_every = integer(name, raw, 0, 0xffffffff); break
    }
  }
  if (!cfg.enabled && gateParameters.some(name => args.flags.has(name)))
    throw new Error('设置门表参数需要 --tsn on')
  if (cfg.enabled) {
    const period = cfg.period_us ?? 1000
    const cycleNs = period * 1000
    const motorNs = Math.floor(cycleNs * (cfg.motor_window_bp ?? 5500) / 10000)
    if (!motorNs || motorNs + (cfg.guard_us ?? 50) * 1000 >= cycleNs)
      throw new Error('门表必须为电机和普通流量都留出发送时间')
    if ((cfg.phase_us ?? 0) >= period) throw new Error('--tsn-phase-us 必须小于门控周期')
  }
  return cfg
}

/** 原生 runtime 在创建时把最终加载目录写入 ENCOS_PLUGIN_PATH；尚未发现或打开网关。 */
export function requireTsnPlugin(pluginPath: string | undefined): void {
  if (!pluginPath) throw new Error('无法确定 Ethernet 插件目录，请指定 --plugin-path')
  const file = join(pluginPath, process.platform === 'win32' ? 'EthernetPlugin.dll' : 'libEthernetPlugin.so')
  const plugin = readFileSync(file)
  if (!plugin.includes('ENCOS_ETHERNET_TSN_CONTROL_V1'))
    throw new Error(`选定的 Ethernet 插件不支持自动配置门表，请使用与 emcli 安装包配套的插件：${file}`)
}
