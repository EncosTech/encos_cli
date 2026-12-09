// SPDX-FileCopyrightText: 2026 Encos
// SPDX-License-Identifier: MIT

import {jsonMode,jsonSample,setJsonResult} from '../json-output.js'

import {
  loadEmcliNative,
  type EmcliNativeApi,
} from '@encos/emcli-native'

import { TSN_FLAGS } from '../ethernet-tsn.js'
import { flagInteger, flagNumberValue, rejectUnknownFlags, type ParsedArgs } from '../args.js'
import { formatFixed, formatPercent, formatBenchTable } from '../format.js'
import { adapterTiming, openRuntime, runtimeOptionsFromArgs } from '../runtime.js'
import { dropRate, summarizeSamples, summarizePinSamples, pinHeaders, pinTable } from '../stats.js'
import { parseInteger, parseMotorTarget, type MotorTarget } from '../target.js'

const DEFAULT_PERIODS = [10, 5, 3, 2, 1]

interface BenchMotor {
  adapterType: string
  interfaceName: string
  slaveId?: number
  busId: number
  motorId: number
}

export async function runBench(args: ParsedArgs, getNative = loadEmcliNative): Promise<number> {
  rejectUnknownFlags(args, [
    ...TSN_FLAGS, 'pin-sample-every',
    'sample-jitter-us',
    'min-packet-threshold',
    'max-drop-count-before-threshold',
    'max-drop-rate-after-threshold',
    'attempts',
    'warmup-ms',
    'periods',
  ])
  if (args.positionals.length === 0) {
    throw new Error('用法: emcli bench <Type:Id[:slave:bus:ALL|motor]...>')
  }
  const attempts = flagInteger(args, 'attempts') ?? 500
  const jitterUs = flagInteger(args, 'sample-jitter-us') ?? 1000
  const minPacketThreshold = flagInteger(args, 'min-packet-threshold') ?? 50
  const maxDropCount = flagInteger(args, 'max-drop-count-before-threshold') ?? 5
  const maxDropRate = flagNumberValue(args, 'max-drop-rate-after-threshold') ?? 0.1
  const warmupMs = flagInteger(args, 'warmup-ms') ?? 200
  const periods = parsePeriods(args)

  const timing = adapterTiming(args, args.positionals.map(link => link.split(':', 1)[0]))
  const runtime = await openRuntime(runtimeOptionsFromArgs(args), timing.tsn)
  const latencyRows: string[][] = []
  const queryRows: string[][] = []
  const pinReports: Array<{ periodMs: number; rows: string[][] }> = []
  try {
    const native = getNative()
    const motors = resolveMotors(native, runtime.getAvailableInterface.bind(runtime), args.positionals, timing)
    const reports:unknown[]=[];setJsonResult({motors:motors.map(motor=>({...motor,slaveId:motor.slaveId??null})),reports})
    let exitCode = 0
    for (const periodMs of periods) {
      const result = native.bench({
        motors,
        timing,
        periodMs,
        attempts,
        warmupMs,
        sampleGapMs: 5,
        jitterUs,
      })
      const lossLimited =
        (result.attempts < minPacketThreshold && result.lost > maxDropCount) ||
        (result.attempts >= minPacketThreshold &&
          dropRate(result.lost, result.attempts) > maxDropRate)
      const status = result.error ? 'error' : result.probeMotorCount === 0 ? 'no probes' : lossLimited ? 'loss limit' : 'ok'
      const pin = summarizePinSamples(result.pinSamples)
      const report={...pin,periodMs,...summarizeSamples(result.samples),attempts:result.attempts,lost:result.lost,status,error:result.error||null}
      reports.push(report);if(jsonMode)jsonSample(report)
      if (result.error) console.error(`Error: ${result.error}`)
      if (!jsonMode) {
        const loss = result.probeMotorCount === 0 ? '-' :
          `${result.lost}/${result.attempts} (${formatPercent(dropRate(result.lost, result.attempts))})`
        const metric = (value: number) => report.count ? formatFixed(value, 2) : '-'
        const period = String(periodMs)
        latencyRows.push([period, ...[report.meanUs, report.p1Us, report.p5Us, report.p50Us,
          report.p95Us, report.p99Us].map(metric)])
        queryRows.push([period, formatFixed(1000 / periodMs, 2), metric(report.opsPerSecond),
          metric(report.errorPercent), String(report.count), loss, status])
        if (pin) pinReports.push({periodMs, rows:pinTable(pin)})
      }
      if (result.error || lossLimited) {
        exitCode = 1
        break
      }
    }
    return exitCode
  } finally {
    runtime.dispose()
    if (queryRows.length) {
      console.log('\nPosition query latency (µs)')
      console.log(formatBenchTable(['Period ms', 'Mean', 'P1', 'P5', 'P50', 'P95', 'P99'], latencyRows))
      console.log('\nQuery results')
      console.log(formatBenchTable(['Period ms', 'Hz', 'op/s', 'MdAPE %', 'Valid', 'Lost/Sent (rate)', 'Status'], queryRows))
      for (const { periodMs, rows } of pinReports) {
        console.log(`\nPIN · ${periodMs} ms`)
        console.log(formatBenchTable(pinHeaders, rows))
      }
    }
  }
}

function parsePeriods(args: ParsedArgs): number[] {
  const raw = args.flags.get('periods')
  if (raw === undefined) return DEFAULT_PERIODS
  if (typeof raw !== 'string') throw new Error('--periods 需要逗号分隔的毫秒数')
  const periods = raw
    .split(',')
    .map(value => Number(value.trim()))
    .filter(value => Number.isFinite(value) && value > 0)
  if (periods.length === 0) throw new Error('--periods 至少需要一个正数')
  return periods
}

function resolveMotors(
  native: EmcliNativeApi,
  availableInterfaces: (type: string) => string[],
  links: string[],
  timing:ReturnType<typeof adapterTiming>,
): BenchMotor[] {
  const result: BenchMotor[] = []
  const seen = new Set<string>()
  const append = (motor: BenchMotor): void => {
    const key = `${motor.adapterType}:${motor.interfaceName}:${motor.slaveId}:${motor.busId}:${motor.motorId}`
    if (seen.has(key)) return
    seen.add(key)
    result.push(motor)
  }
  const scan = (type: string, interfaceName: string, slaveId?: number, busId?: number): void => {
    for (const row of native.scan({timing,
      type,
      interfaceName,
      ...(slaveId === undefined ? {} : { slaveId }),
      ...(busId === undefined ? {} : { busId }),
    })) {
      append({
        adapterType: type,
        interfaceName,
        ...(row.slaveId === null ? {} : { slaveId: row.slaveId }),
        busId: row.busId,
        motorId: row.motorId,
      })
    }
  }

  for (const link of links) {
    const target = parseBenchTarget(link)
    const interfaces =
      target.adapterId === 'ALL' ? availableInterfaces(target.adapterType) : [target.adapterId]
    for (const interfaceName of interfaces) {
      if (target.scope === 'motor' && target.motorId !== undefined && target.busId !== undefined) {
        append({
          adapterType: target.adapterType,
          interfaceName,
          ...(target.slaveId === undefined ? {} : { slaveId: target.slaveId }),
          busId: target.busId,
          motorId: target.motorId,
        })
      } else {
        scan(target.adapterType, interfaceName, target.slaveId, target.busId)
      }
    }
  }
  if (result.length === 0) throw new Error('没有匹配到电机')
  return result
}

function parseBenchTarget(value: string): MotorTarget {
  const parts = value.split(':')
  if (parts.length === 2) {
    return { adapterType: parts[0], adapterId: parts[1], scope: 'adapter' }
  }
  if (parts.length === 3) {
    if (parts[2] === 'ALL') {
      return { adapterType: parts[0], adapterId: parts[1], scope: 'adapter' }
    }
    return {
      adapterType: parts[0],
      adapterId: parts[1],
      scope: 'bus',
      busId: parseInteger(parts[2], 'BusId'),
    }
  }
  return parseMotorTarget(value)
}
