const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseScript,
  words,
  spokenText,
  cueMatched,
  lineScore,
  minCoverage,
  letters,
} = require('../js/core.js');

test('words() normalizes case, punctuation, apostrophes and digits', () => {
  assert.deepEqual(words('The train’s in 6 minutes—TWO!'), [
    'the',
    "train's",
    'in',
    'six',
    'minutes',
    'two',
  ]);
});

test('spokenText() drops parentheticals and brackets', () => {
  assert.equal(spokenText('(beat) You did. [aside] Really.'), 'You did. Really.');
});

test('parseScript() reads colon format with directions', () => {
  const p = parseScript('ELI: You came.\nNORA: (beat) I did.\n\n(A whistle.)\n\nELI: Stay.');
  assert.deepEqual(p.chars, { ELI: 2, NORA: 1 });
  assert.deepEqual(
    p.items.map((i) => i.type),
    ['line', 'line', 'dir', 'line'],
  );
  assert.equal(p.items[2].text, 'A whistle.');
});

test('parseScript() reads acting-edition "NAME. text" format', () => {
  const p = parseScript('SANDRA. Come along, boys!\nMAX. It is too early.');
  assert.deepEqual(Object.keys(p.chars), ['SANDRA', 'MAX']);
  assert.equal(p.items[1].text, 'It is too early.');
});

test("parseScript() reads screenplay layout and (CONT'D)", () => {
  const p = parseScript(
    "ACT ONE\n\nHAMLET\nTo be or not to be.\n(pausing)\nThat is the question.\n\nOPHELIA (CONT'D)\nMy lord.\n\nBLACKOUT",
  );
  assert.deepEqual(p.scenes, [{ i: 0, text: 'ACT ONE' }]);
  assert.equal(p.items[1].char, 'HAMLET');
  assert.equal(p.items[1].text, 'To be or not to be. (pausing) That is the question.');
  assert.equal(p.items[2].char, 'OPHELIA');
  assert.deepEqual(p.items[3], { type: 'dir', text: 'BLACKOUT' });
});

test('parseScript() credits shared lines to every speaker', () => {
  const p = parseScript('SANDRA & MAX: Nana!\nSANDRA: Hush.');
  assert.deepEqual(p.chars, { SANDRA: 2, MAX: 1 });
});

test('cueMatched() finds the cue at the end despite recognition slips', () => {
  const cue = words('trust that clock').slice(-2);
  assert.equal(cueMatched(words('if you trust that clocks'), cue), true);
  assert.equal(cueMatched(words('if you trust um that clock'), cue), true);
});

test('cueMatched() ignores the cue word when it is not near the end', () => {
  const cue = words('clock');
  assert.equal(cueMatched(words('the clock is four minutes fast and nobody minds'), cue), false);
});

test('lineScore() gives word accuracy and the matched words', () => {
  const r = lineScore(
    "The train's in six minutes. Two, if you trust that clock.",
    "the train's in 6 minutes if you trust that clock",
  );
  assert.equal(Math.round(r.acc * 100), 91);
  assert.equal(r.hit.has(5), false); // "two" was skipped
});

test('minCoverage() lets short lines finish on the cue alone', () => {
  assert.equal(minCoverage(3), 0);
  assert.ok(minCoverage(12) > minCoverage(6));
});

test('letters() keeps first letters and punctuation', () => {
  assert.equal(letters('Wait. You came back? (beat)'), 'W. Y c b? (beat)');
});
