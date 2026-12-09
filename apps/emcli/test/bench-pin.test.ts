// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict'
import test from 'node:test'
import { summarizePinSamples, pinTable } from '../src/stats.js'
import { parseArgs } from '../src/args.js'
import { ethernetTsn } from '../src/ethernet-tsn.js'
import { runBench } from '../src/commands/bench.js'
import { Performance } from '../src/studio/performance.js'
import type { EmcliNativeApi, NativeBenchOptions } from '@encos/emcli-native'

function sample(mask: number, factor = 1) {
  const times = [1, 2, 4, 7, 11, 16, 22, 29].map(n => BigInt(n*factor*1000))
  return {
    rawNs: times.map((t,i) => String(t + [100n,100n,20n,4000n,20n,20n,100n,100n][i])),
    gmValid: mask,
    gmNs: times.map((t,i) => mask & (1<<i) ? String(1700000000000000000n+t) : '0'),
  }
}

test('PIN table selects one calibrated population per period and preserves nanoseconds', () => {
  for (const inputs of [[sample(255), sample(255,3)], [sample(0,20), sample(255), sample(255,3)]]) {
    const pin = summarizePinSamples(inputs)!
    const rows = pin.pinSegments
    assert.equal(rows.length,7)
    for (const [i,row] of rows.entries()) {
      const n=i+1
      assert.ok(row)
      for (const [j,p] of [1.02,1.1,2,2,2.9,2.98].entries()) assert.ok(Math.abs(row[j]-n*p)<1e-9)
    }
    for (const [j,p] of [1.02,1.1,2,2,2.9,2.98].entries()) assert.ok(Math.abs(pin.pinTotal[j]-28*p)<1e-9)
    assert.equal(pinTable(pin)[0][0],'1 → 2')
    assert.equal(pinTable(pin).at(-1)?.[0],'T1 → T8')
  }
})
test('PIN table uses only comparable clocks and hides invalid or absent callbacks', () => {
  assert.deepEqual(summarizePinSamples([sample(0)])?.pinSegments.map(row=>row?.[2]??null),[1,null,null,null,5,null,7])
  assert.deepEqual(summarizePinSamples([sample(0x3c)])?.pinSegments.map(row=>row?.[2]??null),[1,null,3,4,5,null,7])
  assert.deepEqual(pinTable(summarizePinSamples([sample(0)])!)[1].slice(1),Array(6).fill('—'))
  assert.equal(summarizePinSamples([]),undefined)
  assert.equal(summarizePinSamples([{...sample(255),rawNs:['1']}]),undefined)
  assert.equal(summarizePinSamples([{...sample(255),gmNs:Array(8).fill('0')}]),undefined)
})
test('end-to-end uses the two raw PC timestamps of each callback before calculating percentiles', () => {
  const a = sample(255), b = sample(255)
  // Complementary slow segments have a constant end-to-end time.
  b.gmNs[1] = String(BigInt(b.gmNs[1]) + 1500n)
  for (const record of [a,b]) record.rawNs[7] = String(BigInt(record.rawNs[7]) + 525n)
  const pin = summarizePinSamples([a,b])!
  assert.deepEqual(pin.pinTotal,Array(6).fill(28.525))
  assert.ok(pin.pinSegments[0]![5] + pin.pinSegments[1]![5] > 3)
  assert.deepEqual(summarizePinSamples([sample(0)])!.pinTotal,Array(6).fill(28))
  const reversed = sample(255)
  reversed.rawNs[7] = '1'
  assert.equal(summarizePinSamples([reversed]),undefined)
})
test('Ethernet sampling interval and gate mode are independent', () => {
  const config=(...args:string[])=>ethernetTsn(parseArgs(['bench',...args]),['Ethernet'])
  assert.equal(config(),undefined)
  assert.deepEqual(config('--pin-sample-every','0'),{sample_every:0})
  assert.deepEqual(config('--pin-sample-every','4','--tsn','off'),{enabled:false,sample_every:4})
  assert.throws(()=>config('--pin-sample-every','-1'))
})

test('CLI and Studio group identical callback samples by period, including periods without a table',async t=>{
  const inputs = [[sample(255)], [sample(0,100),sample(255)], [sample(0x3c)], [sample(0)], []]
  const periods = [10,5,3,2,1]
  const getNative = () => ({
    bench(options: NativeBenchOptions) {
      console.log('driver diagnostic')
      assert.equal(options.timing?.tsn?.sample_every,2)
      assert.deepEqual(options.motors.map(m=>[m.adapterType,m.interfaceName,m.slaveId,m.busId,m.motorId]),
                       [['Ethernet','enp3s0',249,0,1]])
      return {samples:[42],attempts:1,lost:0,probeMotorCount:1,error:'',pinSamples:inputs[periods.indexOf(options.periodMs)]}
    },
  }) as EmcliNativeApi
  const output:string[]=[]
  t.mock.method(console,'log',(...args:unknown[])=>output.push(...args.join(' ').split('\n')))
  assert.equal(await runBench(parseArgs(['bench','Ethernet:enp3s0:249:0:1','--pin-sample-every','2']),getNative),0)
  const latencyTitle = output.indexOf('Position query latency (µs)')
  const queryTitle = output.indexOf('Query results')
  assert.ok(latencyTitle > output.lastIndexOf('driver diagnostic'))
  assert.ok(queryTitle > latencyTitle)
  assert.deepEqual(output[latencyTitle+1].split(/ {2,}/), ['Period ms','Mean','P1','P5','P50','P95','P99'])
  assert.deepEqual(output[queryTitle+1].split(/ {2,}/), ['Period ms','Hz','op/s','MdAPE %','Valid','Lost/Sent (rate)','Status'])
  for (const [i, period] of periods.entries()) {
    assert.deepEqual(output[latencyTitle+3+i].trim().split(/ {2,}/), [String(period), ...Array(6).fill('42.00')])
    const row = output[queryTitle+3+i].trim().split(/ {2,}/)
    assert.deepEqual(row.slice(0,2), [String(period), (1000/period).toFixed(2)])
    assert.deepEqual(row.slice(-3), ['1','0/1 (0.00%)','ok'])
  }
  assert.equal(output.filter(line=>line.includes('Segment (µs)')).length,4)
  const studio = new Performance(getNative,()=>{})
  const scope={adapterKey:'test'}
  const report = studio.bench({key:'test',type:'Ethernet',interfaceName:'enp3s0',devices:[],
    buses:[{busId:0,slaveId:249}],motors:[{key:'m',...scope,busId:0,slaveId:249,motorId:1,canfd:false,eff:false}]},scope,undefined,{sample_every:2})
  assert.equal(report.kind,'bench')
  if (report.kind!=='bench') return
  for (const [i,row] of report.rows.entries()) {
    assert.equal(row.meanUs,42)
    const heading=`PIN · ${row.periodMs} ms`, offset=output.indexOf(heading)
    const expected = summarizePinSamples(inputs[i])
    assert.deepEqual(row.pinSegments,expected?.pinSegments)
    assert.deepEqual(row.pinTotal,expected?.pinTotal)
    if (row.pinSegments && expected) {
      assert.ok(offset>=0)
      assert.deepEqual(output.slice(offset+3,offset+11).map(line=>line.trim().split(/\s{2,}/)),pinTable(expected))
    } else assert.equal(offset,-1)
  }
})

test('CLI preserves the driver capability error when opening a PIN Bench', async () => {
  const reason = 'PIN sampling unavailable on enp3s0 (driver: r8169): missing: PTP hardware clock (PHC)'
  const native = () => ({bench() { throw new Error(reason) }}) as EmcliNativeApi
  await assert.rejects(runBench(parseArgs(['bench','Ethernet:enp3s0:249:0:1','--pin-sample-every','100']),native),
    {message:reason})
})
