import { describe, expect, it } from 'vitest';
import { depthsFor, depthsProblem, leftOutLines, readDepths } from './boardDepths';

describe('typed board depths', () => {
  it('reads null and numbers, and refuses anything else by name', () => {
    expect(readDepths(null)).toBeNull();
    expect(readDepths([-5, 0, 2.5])).toEqual([-5, 0, 2.5]);
    expect(readDepths([-5, null])).toEqual([-5, null]);
    expect(() => readDepths(['0', 5])).toThrow('image.depths_mm');
    expect(() => readDepths(undefined)).toThrow('image.depths_mm');
  });

  it('keeps what was typed when the image count changes', () => {
    expect(depthsFor([-5, 5], 3)).toEqual([-5, 5, null]);
    expect(depthsFor([-5, 0, 5], 2)).toEqual([-5, 0]);
    expect(depthsFor(null, 2)).toEqual([null, null]);
  });

  it('needs one depth per image and two that differ', () => {
    expect(depthsProblem([0, 0, 0], 3)).toMatch('two different');
    expect(depthsProblem([0, 5], 3)).toBe('Depths are typed for 2 images and there are 3');
    expect(depthsProblem([0, 5, 5], 3)).toBeNull();
    expect(depthsProblem([0, 5], null)).toBeNull();
  });

  it('asks for the depth of an image nobody typed one for', () => {
    expect(depthsProblem([-5, 0, null, 5], 4)).toBe('Type the board depth of image 3');
  });

  it('names each image a fit left out', () => {
    expect(leftOutLines({ '1': {}, '2': { '4': 'refused: too dark' } })).toEqual(['Camera 2, image 4: refused: too dark']);
    expect(leftOutLines(null)).toEqual([]);
  });
});
