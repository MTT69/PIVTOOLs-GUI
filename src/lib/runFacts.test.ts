import { describe, expect, it } from 'vitest';
import { parseNumberField } from '@/lib/numberField';
import { everydayTime, factsOfRow, TIME_STEP_RULE, withUpdatedRuns, type RunFacts } from './runFacts';

const run = (index: number, source: string, dt_s: number | null = null): RunFacts => ({
  index, source, label: source, dt_s, dt_origin: dt_s === null ? null : 'typed', sheets: {}, error: null,
});

describe('the time step box', () => {
  it('reads seconds, plain or with an exponent', () => {
    expect(parseNumberField('5e-6', TIME_STEP_RULE)).toEqual({ ok: true, value: 0.000005 });
    expect(parseNumberField('0.000005', TIME_STEP_RULE)).toEqual({ ok: true, value: 0.000005 });
  });

  it('clears when blank and refuses zero, a negative and text', () => {
    expect(parseNumberField('', TIME_STEP_RULE)).toEqual({ ok: true, value: null });
    for (const text of ['0', '-1e-6', '5us']) expect(parseNumberField(text, TIME_STEP_RULE).ok).toBe(false);
  });
});

describe('everydayTime', () => {
  it.each([
    [5e-6, '5 µs'], [1e-3, '1 ms'], [2e-4, '200 µs'], [0.04, '40 ms'], [2, '2 s'], [250e-9, '250 ns'], [1.25e-5, '12.5 µs'],
    [5e-10, '0.5 ns'],
  ])('%s s is %s', (seconds, text) => expect(everydayTime(seconds)).toBe(text));
});

describe('factsOfRow', () => {
  const runs = [run(0, 'C:/a'), run(1, 'C:/b')];
  it('matches the row by its place and its saved path', () => {
    expect(factsOfRow(runs, 1, 'C:/b')).toBe(runs[1]);
  });
  it('gives nothing for an unsaved row, or while the facts still describe the old path', () => {
    expect(factsOfRow(runs, null, '')).toBeNull();
    expect(factsOfRow(runs, 1, 'C:/new')).toBeNull();
  });
});

it('withUpdatedRuns replaces only the runs a reply carries', () => {
  const runs = [run(0, 'a'), run(1, 'b')];
  const changed = run(1, 'b', 1e-3);
  expect(withUpdatedRuns(runs, [changed])).toEqual([runs[0], changed]);
});
