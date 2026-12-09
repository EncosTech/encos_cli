// SPDX-License-Identifier: MIT

import test from 'node:test'
import assert from 'node:assert/strict'
import { NativeSession } from '../src/studio/native-session.js'
import type { PerformanceUpdate } from '../src/studio/protocol.js'

test(
  'backend enforces configuration isolation and statistics do not stop stress',
  { timeout: 20000 },
  async () => {
    const updates: PerformanceUpdate[] = []

    const session = new NativeSession(
      (event) => {
        if (event.type === 'performance') updates.push(event.update)
      },
      { demo: true },
    )

    await session.initialize()

    try {
      await session.request({ type: 'view', view: 'adapter-config' })

      await assert.rejects(
        session.request({ type: 'add', adapterType: 'Fake', interfaceName: 'isolated' }),
        /unavailable/,
      )

      await session.request({ type: 'view', view: 'single' })
      await session.request({ type: 'add', adapterType: 'Fake', interfaceName: 'statistics-test' })

      const adapter = session.state().adapters[0]

      await session.request({
        type: 'stress-start',
        scope: { adapterKey: adapter.key },
        motorKeys: adapter.motors.slice(0, 1).map((m) => m.key),
        frequencyHz: 10,
      })

      const before = updates.length

      assert.equal(
        await session.request({ type: 'adapter-statistics', adapterKey: adapter.key }),
        null,
      )

      await assert.rejects(
        session.request({ type: 'view', view: 'adapter-config' }),
        /Disconnect all adapters/,
      )

      assert.equal(session.state().view, 'single')

      assert.equal(
        updates.slice(before).some((update) => !update.running),
        false,
        'read-only stats and rejected view must not stop stress',
      )

      await session.request({ type: 'stress-stop' })
      await session.request({ type: 'remove', adapterKey: adapter.key })
      await session.request({ type: 'view', view: 'adapter-config' })

      await assert.rejects(
        session.request({ type: 'adapter-config-open', port: 'invalid' }),
        /valid serial port/,
      )
    } finally {
      await session.request({ type: 'shutdown' })
    }
  },
)

test('profile Bench waits for both Ethernet peers and restores the original motor format', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date'], now: 1})
  const session = new NativeSession(() => {})
  const openings: number[] = [], formats: unknown[] = [], profiles: unknown[] = []
  let releases = 0, benchRuns = 0, lastRelease = 0
  const dispose = () => { releases++; lastRelease = Date.now() }
  const properties = {kt:0.5}
  const motor = {properties,canfd:true,eff:true,key:'m',adapterKey:'eth',busId:0,slaveId:249,motorId:1}
  const info = {key:'eth',interfaceName:'test',type:'Ethernet',motors:[motor],devices:[],buses:[{busId:0,slaveId:249},{busId:1,slaveId:249}],
    timing:{bitrate:1000000},busTiming:{'[249,1]':{bitrate:500000,sample_point:0.8}}}
  Object.assign(session, {
    adapters:new Map([['eth',{info,adapter:{dispose}}]]),
    runtime:{createAdapter({extend}:{extend:unknown}) {
      profiles.push(extend)
      openings.push(Date.now()-lastRelease)
      if (openings.length === 1) throw new Error('Ethernet route to 192.168.100.250 on test: Kernel route lookup: Network is unreachable')
      return {dispose,getBus:()=>({getMotor:(_id:number,options:unknown)=>{
        formats.push(options)
        return {}
      }})}
    }},
    performance:{bench(){benchRuns++}},
  })
  const done=session.request({type:'bench',scope:{adapterKey:'eth'},motorKeys:['m'],tsn:{enabled:true,sample_every:100}})
  const settled = Promise.allSettled([done])
  for(let i=0;i<30;i++) {
    await new Promise<void>(resolve=>setImmediate(resolve))
    t.mock.timers.tick(500)
  }
  await settled
  await done
  assert.equal(releases,2)
  assert.equal(benchRuns,1)
  assert.equal(openings.length,3)
  const original = {bitrate:1000000n,buses:{'249:1':{bitrate:500000n,sample_point:0.8}}}
  const bench = {...original,tsn:{enabled:true,sample_every:100n}}
  assert.deepEqual(profiles,[bench,bench,original])
  assert.ok(openings.every(ms=>ms>=5000))
  assert.deepEqual(formats,[{properties,canfd:true,frameFlags:1},{properties,canfd:true,frameFlags:1}])
})

test('a rejected gate is reported once and Studio reopens in its original profile', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const session = new NativeSession(() => {})
  const info = {key:'eth',type:'Ethernet',interfaceName:'test',devices:[],buses:[{busId:0,slaveId:249}],
    motors:[{key:'m',adapterKey:'eth',busId:0,slaveId:249,motorId:1,canfd:false,eff:false}]}
  const opened: unknown[] = []
  Object.assign(session,{
    adapters:new Map([['eth',{info,adapter:{dispose(){}}}]]),
    runtime:{createAdapter({extend}:{extend?:unknown}) {
      opened.push(extend)
      if(extend)throw new Error('External gate is in use')
      return {getBus:()=>({getMotor:()=>({})})}
    }},
    performance:{bench(){assert.fail('must not run Bench after a gate error')}},
  })
  const rejected=assert.rejects(session.request({type:'bench',scope:{adapterKey:'eth'},tsn:{enabled:true}}),/External gate is in use/)
  for(let i=0;i<3;i++){await new Promise<void>(resolve=>setImmediate(resolve));t.mock.timers.tick(5500)}
  await rejected
  assert.equal(opened.length,2)
  assert.equal(opened[1],undefined)
  assert.deepEqual(session.state().adapters,[info])
})
