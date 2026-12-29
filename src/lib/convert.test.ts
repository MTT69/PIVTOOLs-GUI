import { describe, expect, it } from 'vitest';
import { methodInUse, methodsFor, outOfDateText, readWaiting } from './convert';

describe('methodsFor', () => {
  it('offers stereo for instantaneous vectors only', () => {
    expect(methodsFor('instantaneous')).toEqual(['planar', 'stereo', 'scale_factor']);
    expect(methodsFor('ensemble')).toEqual(['planar', 'scale_factor']);
  });
});

describe('methodInUse', () => {
  it('is the active calibration where it can be used, else none', () => {
    expect(methodInUse('stereo', 'instantaneous')).toBe('stereo');
    expect(methodInUse('stereo', 'ensemble')).toBeNull();
    expect(methodInUse(null, 'instantaneous')).toBeNull();
  });
});

describe('replies', () => {
  it('refuses a status that does not say which runs wait', () => {
    expect(() => readWaiting(undefined, 'apply status')).toThrow('waiting');
    expect(readWaiting([], 'apply status')).toEqual([]);
  });
  it('joins the reasons a result is out of date', () => {
    expect(outOfDateText([])).toBeNull();
    expect(outOfDateText(undefined)).toBeNull();
    expect(outOfDateText(['the light sheet was changed', 'the camera model was remade']))
      .toBe('Out of date: the light sheet was changed; the camera model was remade.');
  });
});
