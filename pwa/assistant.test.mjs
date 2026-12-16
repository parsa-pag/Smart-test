import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../app/src/main/assets/assistant.js', import.meta.url), 'utf8');

function loadHelpers(db = {}) {
  const window = {
    __PAG_ASSISTANT_CONTEXT: {
      DB: Object.assign({ settings: { dailyGoalHours: 3 }, categories: [{ id: 1, name: 'ریاضی' }, { id: 2, name: 'فیزیک' }], tasks: [], meta: {} }, db),
      weekDays: () => ['1405-10-05', '1405-10-06', '1405-10-07', '1405-10-08', '1405-10-09', '1405-10-10', '1405-10-11']
    }
  };
  const document = { createElement: () => ({ textContent: '' }), head: { appendChild() {} } };
  const sandbox = { window, document, console, Math, Date, Number, Array, String, RegExp, JSON };
  vm.runInNewContext(source, sandbox, { timeout: 1000 });
  return window.PAG_ASSISTANT_TESTS;
}

test('recognizes weekly planning requests in Persian', () => {
  const h = loadHelpers();
  assert.equal(h.plannerIntent('برای هفته آینده برام برنامه‌ریزی کن'), true);
  assert.equal(h.plannerIntent('سلام، حالت چطوره؟'), false);
});

test('normalizes Persian and Arabic numerals', () => {
  const h = loadHelpers();
  assert.equal(h.normalizeDigits('۳ ساعت و ٢ دقیقه'), '3 ساعت و 2 دقیقه');
});

test('parses time values safely', () => {
  const h = loadHelpers();
  assert.equal(h.parseTime('16:30'), 990);
  assert.equal(h.parseTime('25:90'), null);
  assert.equal(h.timeText(990), '16:30');
});

test('builds a Saturday-to-Wednesday weekly proposal with the requested duration', () => {
  const h = loadHelpers();
  const result = h.parsePlannerRequest('شنبه تا چهارشنبه روزی ۳ ساعت درس‌ها: ریاضی، فیزیک');
  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(result.days), [0, 1, 2, 3, 4]);
  assert.equal(result.tasks.length, 15);
  assert.equal(result.tasks[0].from, '16:00');
  assert.equal(result.tasks[0].to, '17:00');
});

test('does not confuse Thursday with Saturday when selecting one weekday', () => {
  const h = loadHelpers();
  const result = h.parsePlannerRequest('پنجشنبه روزی ۲ ساعت درس‌ها: ریاضی');
  assert.equal(result.ok, true);
  assert.deepEqual(Array.from(result.days), [5]);
  assert.equal(result.tasks.length, 2);
});

test('avoids existing fixed-time tasks when proposing a schedule', () => {
  const h = loadHelpers({
    tasks: [{ kind: 'day', date: '1405-10-05', mode: 'time', from: '16:00', to: '17:00' }]
  });
  const result = h.parsePlannerRequest('شنبه روزی ۱ ساعت درس‌ها: ریاضی');
  assert.equal(result.ok, true);
  assert.equal(result.tasks[0].from, '17:15');
});
