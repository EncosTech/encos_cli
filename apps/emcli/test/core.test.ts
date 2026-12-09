// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import stringWidth from 'string-width'

import { formatControlRow, formatStatsLine, formatBenchTable, formatBatchControlHeader, formatControlHeader, printTable } from '../src/format.js'
import { summarizeSamples, percentile } from '../src/stats.js'
import { parseMotorConnection, parseMotorTarget, parseScanTarget } from '../src/target.js'

test('plain adapter listing retains its original padded rows', t => {
  const log = t.mock.method(console, 'log', () => {})
  printTable(['Adapter','Interface'], [['Fake','demo'],['Ethernet','enp3s0']])
  assert.deepEqual(log.mock.calls.map(call => call.arguments[0]), [
    'Adapter   Interface', '--------  ---------', 'Fake      demo     ', 'Ethernet  enp3s0   ',
  ])
})

test('Bench matches the accepted query table byte for byte in wide terminals and files', () => {
  const headers = ['Period ms','Hz','op/s','MdAPE %','Valid','Lost/Sent (rate)','Status']
  const rows = [['2','500.00','2936.37','1.66','140','0/140 (0.00%)','ok']]
  const expected = [
    'Period ms  Hz      op/s     MdAPE %  Valid  Lost/Sent (rate)  Status',
    '---------  ------  -------  -------  -----  ----------------  ------',
    '2          500.00  2936.37  1.66     140    0/140 (0.00%)     ok',
  ].join('\n')
  for (const width of [80, 160, Infinity]) assert.equal(formatBenchTable(headers, rows, width), expected)
})

test('narrow Bench tables repeat the period and preserve the order of all metrics', () => {
  const headers = ['Period ms','Mean','P1','P5','P50','P95','P99']
  const rows = [['2','347.03','273.02','319.67','340.56','439.24','480.69']]
  const table = formatBenchTable(headers, rows, 40)
  const panels = table.split('\n\n')
  assert.ok(panels.length > 1)
  const fields: string[] = [], values: string[] = []
  for (const panel of panels) {
    const [head, rule, row] = panel.split('\n')
    assert.ok(Math.max(...[head, rule, row].map(stringWidth)) <= 40)
    assert.ok(head.startsWith('Period ms') && row.startsWith('2 '))
    fields.push(...head.split(/ {2,}/).slice(1))
    values.push(...row.split(/ {2,}/).slice(1))
  }
  assert.deepEqual(fields, headers.slice(1))
  assert.deepEqual(values, rows[0].slice(1))
})

test('very narrow Bench cells wrap without splitting a grapheme', () => {
  const label = '段👩‍🔬e\u0301'.repeat(7)
  const table = formatBenchTable(['Segment (µs)','P1'], [[label, '1.25']], 20)
  for (const line of table.split('\n')) assert.ok(stringWidth(line) <= 20, line)
  assert.ok(table.replace(/\s/g,'').includes(label))
})

test('control keeps the fixed-width single and batch headers', () => {
  assert.equal(formatControlHeader(), '   pos_deg        spd        tor        cur        tmp    mos_tmp  err')
  assert.equal(formatBatchControlHeader(), 'slave    bus     id  ' + formatControlHeader())
})

test('control feedback retains six fractional digits for large signed values', () => {
  const row = formatControlRow({positionDeg:-1080.25, speed:-1234.56789, torque:1,
    current:2, motorTemperature:30, mosTemperature:35, error:'NoError'})
  assert.match(row, /-1080\.250000\s+-1234\.567890\s+1\.000000/)
})

test('stress retains the original field names, units, hierarchy and receive-rate denominator', () => {
  assert.equal(formatStatsLine('Adapter Fake:demo', {sent:10,received:7}, 2, 1),
    '  Adapter Fake:demo: drop_rate=30.00% drop=3/10 actual_fps=3.50')
  assert.equal(formatStatsLine('Overview', {sent:0,received:0}, 0, 0),
    'Overview: drop_rate=0.00% drop=0/0 actual_fps=0.00')
})

test('parses motor targets with all supported scopes', () => {
  assert.deepEqual(parseMotorTarget('Can:can0:ALL'), {
    adapterType: 'Can',
    adapterId: 'can0',
    scope: 'adapter',
  })
  assert.deepEqual(parseMotorTarget('Can:can0:0:1'), {
    adapterType: 'Can',
    adapterId: 'can0',
    scope: 'motor',
    busId: 0,
    motorId: 1,
  })
  assert.deepEqual(parseMotorTarget('Ethercat:eth0:3:0:ALL'), {
    adapterType: 'Ethercat',
    adapterId: 'eth0',
    scope: 'bus',
    slaveId: 3,
    busId: 0,
  })
  assert.throws(() => parseMotorTarget('Can:can0'), /无效目标/)
})

test('parses scan targets and trajectory connections', () => {
  assert.deepEqual(parseScanTarget('Ethercat:eth0:3:0'), {
    adapterType: 'Ethercat',
    adapterId: 'eth0',
    slaveId: 3,
    busId: 0,
  })
  assert.deepEqual(parseMotorConnection('Ethercat:eth0:0:1'), {
    adapterType: 'Ethercat',
    adapterId: 'eth0',
    busId: 0,
    motorId: 1,
  })
  assert.deepEqual(parseMotorConnection('Ethercat:eth0:3:0:2'), {
    adapterType: 'Ethercat',
    adapterId: 'eth0',
    slaveId: 3,
    busId: 0,
    motorId: 2,
  })
})

test('computes percentiles and MdAPE like the legacy bench', () => {
  const summary = summarizeSamples([1, 2, 3, 4, 5])
  assert.equal(summary.meanUs, 3)
  assert.equal(summary.p50Us, 3)
  assert.equal(percentile([1, 2, 3, 4, 5], 0.01), 1.04)
  assert.equal(summary.opsPerSecond, 1e6 / 3)
  assert.equal(summary.errorPercent, 40)
})
