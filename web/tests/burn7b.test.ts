import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hasScanContent, splitClauses, stripScanText } from '../src/lib/clauses.ts'

// Python str.isspace() code points (what POST /api/scan's text.strip() removes).
const PYTHON_WHITESPACE = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002,
  0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
])

test('R3 #4: Dissection blank rule matches the scan API for every BMP code point', () => {
  for (let code = 0; code <= 0xffff; code += 1) {
    if (code >= 0xd800 && code <= 0xdfff) continue
    const char = String.fromCharCode(code)
    assert.equal(hasScanContent(char), !PYTHON_WHITESPACE.has(code), `U+${code.toString(16)}`)
  }
})

test('R3 #4: U+FEFF-only text is content; U+001C and NEL are blank', () => {
  assert.equal(hasScanContent('﻿'), true)
  assert.equal(hasScanContent('\u001c'), false)
  assert.equal(hasScanContent('\u0085'), false)
  assert.equal(hasScanContent(' \t　'), false)
  assert.equal(hasScanContent('  hi  '), true)
  assert.equal(stripScanText('\u001c﻿hi\u0085 '), '﻿hi')
  assert.equal(stripScanText(' '), '')
})

test('R3 #4: clause scanText uses the API blank rule', () => {
  assert.equal(splitClauses('﻿')[0]?.scanText, '﻿')
  assert.equal(splitClauses('\u001c')[0]?.scanText, null)
  const slices = splitClauses('Do this.\u001c\u0085\nThen that.')
  assert.equal(slices.map((slice) => slice.text).join(''), 'Do this.\u001c\u0085\nThen that.')
  // trim() kept the U+001C/NEL tail ('Do this.\u001c\u0085'); the API strips it.
  // Since R8 #6, U+001C after the stop is a boundary, so that tail is unscored glue.
  assert.deepEqual(
    slices.map((slice) => slice.scanText),
    ['Do this.', null, 'Then that.'],
  )
})
