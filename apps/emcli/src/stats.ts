// SPDX-License-Identifier: MIT
import type { NativeBenchResult } from '@encos/emcli-native'

export function percentile(sorted: readonly number[], fraction: number): number {
  if (sorted.length === 0) return Number.NaN
  const index = fraction * (sorted.length - 1)
  const lower = Math.floor(index)
  const upper = Math.min(lower + 1, sorted.length - 1)
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower)
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN
  const sorted = [...values].sort((left, right) => left - right)
  return percentile(sorted, 0.5)
}

export interface BenchSummary {
  count: number
  meanUs: number
  p1Us: number
  p5Us: number
  p50Us: number
  p95Us: number
  p99Us: number
  opsPerSecond: number
  errorPercent: number
}

export function summarizeSamples(samplesUs: readonly number[]): BenchSummary {
  if (samplesUs.length === 0) {
    return {
      count: 0,
      meanUs: Number.NaN,
      p1Us: Number.NaN,
      p5Us: Number.NaN,
      p50Us: Number.NaN,
      p95Us: Number.NaN,
      p99Us: Number.NaN,
      opsPerSecond: Number.NaN,
      errorPercent: Number.NaN,
    }
  }
  const sorted = [...samplesUs].sort((left, right) => left - right)
  const p50 = percentile(sorted, 0.5)
  const deviations = sorted.map(value => Math.abs(value - p50) / value)
  return {
    count: sorted.length,
    meanUs: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    p1Us: percentile(sorted, 0.01),
    p5Us: percentile(sorted, 0.05),
    p50Us: p50,
    p95Us: percentile(sorted, 0.95),
    p99Us: percentile(sorted, 0.99),
    opsPerSecond: 1e6 / p50,
    errorPercent: 100 * median(deviations),
  }
}

export function dropRate(lost: number, attempts: number): number {
  return attempts === 0 ? 0 : lost / attempts
}

export const pinHeaders = ['Segment (µs)', 'P1', 'P5', 'Mean', 'P50', 'P95', 'P99']
export interface PinReport {
  pinSegments: Array<number[] | null>
  pinTotal: number[]
}

function pinStatistics(values: number[]): number[] {
  const sorted = values.sort((a, b) => a - b)
  const mean = sorted.reduce((sum, value) => sum + value, 0) / sorted.length
  return [percentile(sorted, 0.01), percentile(sorted, 0.05), mean,
    percentile(sorted, 0.5), percentile(sorted, 0.95), percentile(sorted, 0.99)]
}

export function summarizePinSamples(samples: NativeBenchResult['pinSamples']): PinReport | undefined {
  type Measurement = {segments: Array<number | null>; total: number}
  const complete: Measurement[] = []
  const partial: Measurement[] = []
  for (const {rawNs, gmNs, gmValid} of samples ?? []) {
    if (rawNs.length !== 8 || gmNs.length !== 8 || !Number.isInteger(gmValid) || gmValid < 0 || gmValid > 255 ||
        !rawNs.every(value => /^[1-9]\d*$/.test(value)) ||
        !gmNs.every((value,i) => !(gmValid & (1<<i)) || /^[1-9]\d*$/.test(value))) continue
    // Native timestamps stay decimal strings until subtraction; a GM epoch exceeds JS integer precision.
    const segments = Array.from({length:7}, (_,i) => {
      const mask = 3<<i
      const clock = (gmValid & mask) === mask ? gmNs : [0,4,6].includes(i) ? rawNs : undefined
      return clock ? Number(BigInt(clock[i+1])-BigInt(clock[i]))/1000 : null
    })
    // T1 and T8 always use the same host monotonic clock, even without a GM conversion.
    const total = Number(BigInt(rawNs[7]) - BigInt(rawNs[0])) / 1000
    if (!Number.isFinite(total) || total < 0 ||
        segments.some(value => value !== null && (!Number.isFinite(value) || value < 0))) continue
    const population = gmValid === 255 ? complete : partial
    population.push({segments, total})
  }
  const population = complete.length ? complete : partial
  if (!population.length) return undefined
  const pinSegments = Array.from({length:7}, (_,i) => {
    const values = population.map(sample => sample.segments[i]).filter((v): v is number => v !== null)
    return values.length ? pinStatistics(values) : null
  })
  return {pinSegments, pinTotal:pinStatistics(population.map(sample => sample.total))}
}

export function pinTable({pinSegments, pinTotal}: Pick<PinReport,'pinSegments'> & {pinTotal?: number[]}): string[][] {
  const rows = pinTotal ? [...pinSegments, pinTotal] : pinSegments
  return rows.map((row,i) => [
    i === pinSegments.length ? 'T1 → T8' : `${i+1} → ${i+2}`,
    ...pinHeaders.slice(1).map((_,j) => row ? row[j].toFixed(2) : '—'),
  ])
}
