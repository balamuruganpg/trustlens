import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareCasesNewestFirst as compare } from '../src/lib/caseOrder.ts'

const HOST_TIME_ZONES = ['UTC', 'Asia/Kathmandu', 'America/New_York']
const EPOCH = '1970-01-01T00:00:00.000Z'
const MIDNIGHT = '2026-11-28T00:00:00.000Z'
const SECOND = '2026-11-28T15:04:05.000Z'
const PRECISE = '2026-11-28T15:04:05.123456Z'
const EARLY = '0001-11-28T15:04:05.000Z'
const EARLY_WITH_OFFSET = '0001-11-28T14:02:05.000Z'

function checkCases(cases: [createdAt: string, instant: string][]) {
  const originalTimeZone = process.env.TZ
  const epoch = { id: '10', created_at: EPOCH }
  const failures: string[] = []

  try {
    for (const zone of HOST_TIME_ZONES) {
      process.env.TZ = zone
      for (const [createdAt, instant] of cases) {
        const row = { id: '9', created_at: createdAt }
        const reference = { ...row, created_at: instant }
        const expectedOrder = Date.parse(instant) > 0 ? '9,10' : '10,9'
        const order = [epoch, row].sort(compare).map(({ id }) => id).join(',')
        const exact = compare(row, reference) === 0 && compare(reference, row) === 0
        if (order !== expectedOrder || !exact) {
          failures.push(`${zone} ${createdAt} should sort ${expectedOrder} at ${instant} (order ${order}, instant match ${exact})`)
        }
      }
    }
  } finally {
    if (originalTimeZone === undefined) delete process.env.TZ
    else process.env.TZ = originalTimeZone
  }

  assert.deepEqual(failures, [])
}

test('round 33 F1 preserves unprefixed offset seconds after a sign comment', () => {
  checkCases([
    ['2026-11-28T15:04:05-(x)00:00:01', '2026-11-28T15:04:06.000Z'],
    ['2026-11-28T15:04:05.123456Z-(x)01:02:03.25', '2026-11-28T16:06:08.373456Z'],
  ])
})

test('round 33 F2 preserves short unprefixed offsets after a clock comment', () => {
  checkCases([
    ['2026-11-28T15:04:05(x)+01:30', '2026-11-28T13:34:05.000Z'],
    ['2026-11-28 15:04:05 (x)(y) -01:30', '2026-11-28T16:34:05.000Z'],
  ])
})

test('round 33 F3 preserves the clock before consecutive bare UTC zones', () => {
  checkCases([
    ['2026-11-28 15:04:05(x) GMT UTC', SECOND],
    ['2026-11-28T15:04:05(x) GMT UTC', SECOND],
    ['2026-11-28 15:04:05(x) GMT', SECOND],
    ['2026-11-28T15:04:05(x) UTC', SECOND],
  ])
})

test('round 33 F4 lets a trailing bare zone override valid unprefixed offset seconds', () => {
  checkCases([
    ['2026-11-28T15:04:05+00:00:01 UTC', SECOND],
    ['2026-11-28T15:04:05(x)+00:00:01 UTC', SECOND],
    ['2026-11-28T15:04:05 GMT+00:00:01 UTC', SECOND],
    ['2026-11-28T15:04:05(x) GMT+00:00:01 UTC', SECOND],
    ['2026-11-28T15:04:05+00:00:01', '2026-11-28T15:04:04.000Z'],
    ['2026-11-28T15:04:05(x)+00:00:01', '2026-11-28T15:04:04.000Z'],
    ['2026-11-28T15:04:05.123456-235959 GMT UTC', PRECISE],
    ['2026-11-28T15:04:05+24:00:00 UTC', EPOCH],
    ['2026-11-28T15:04:05+00000 UTC', EPOCH],
  ])
})

test('round 33 F5 preserves compact and ISO week dates with internal comments', () => {
  checkCases([
    ['2026(x)1128', MIDNIGHT],
    ['202611(x)28T15:04:05', SECOND],
    ['2026-(x)W48-6', MIDNIGHT],
    ['2026-W48-(x)6T15:04:05', SECOND],
    ['2026-W48-6T15:04:05.123456(x)', PRECISE],
  ])
})

test('round 33 F6 retains legacy clock fractions after a dot', () => {
  checkCases([
    ['2026.11.28(x).15:04:05.123456 GMT', PRECISE],
    ['2026/11/28(x).15:04:05.123456 GMT', PRECISE],
    ['2026.11.28.15:04:05.123456 GMT', PRECISE],
    ['2026/11/28.15:04:05.123456 GMT', PRECISE],
    ['2026.11.28.(x)15:04:05.123456 GMT', PRECISE],
    ['2026/11/28.(x)15:04:05.123456 GMT', PRECISE],
  ])
})

test('round 33 F7 keeps early ISO years when a clock comment precedes GMT', () => {
  checkCases([
    ['0001-11-28 15:04:05 (x) GMT+00', EARLY],
    ['0001-11-28 15:04:05 (x) GMT', EARLY],
    ['0001-11-28 15:04:05 GMT+00', EARLY],
    ['0001-11-28 15:04:05 GMT', EARLY],
    ['0001-11-28 15:04:05.123456 (x) GMT+00', '0001-11-28T15:04:05.123456Z'],
    ['0001-11-28 15:04:05.123456 (x) GMT', '0001-11-28T15:04:05.123456Z'],
  ])
})

test('round 33 F8 pads short offset fields without reinterpreting the early ISO year', () => {
  checkCases([
    ['0001-11-28(x) 15:04:05 GMT+1:2', EARLY_WITH_OFFSET],
    ['0001-(x)11-28 15:04:05 GMT+1:2', EARLY_WITH_OFFSET],
    ['0001-11-28 15:04:05 GMT+1:2', EARLY_WITH_OFFSET],
    ['0001-11-28(x) 15:04:05 GMT+01:02', EARLY_WITH_OFFSET],
    ['0001-(x)11-28 15:04:05 GMT+01:02', EARLY_WITH_OFFSET],
    ['0001-11-28(x) 15:04:05.123456 GMT+1:2', '0001-11-28T14:02:05.123456Z'],
  ])
})
