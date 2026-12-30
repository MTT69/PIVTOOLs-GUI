import { describe, expect, it } from 'vitest';
import { parseJobStart, readApplyJobStatus } from './applyJob';

describe('readApplyJobStatus', () => {
  it('names each conversion that failed beside the folders the others wrote', () => {
    const read = readApplyJobStatus({
      status: 'failed', error: '1 of 3 conversions failed. b/Cam1: no vectors', warnings: [], waiting: [], total: 3,
      out_dirs: ['r/a', 'r/c'], failed: [{ index: 1, label: 'b/Cam1', reason: 'no vectors' }],
    });
    expect(read.failed).toEqual([{ index: 1, label: 'b/Cam1', reason: 'no vectors' }]);
    expect(read.out_dirs).toEqual(['r/a', 'r/c']);
  });
});

describe('parseJobStart', () => {
  it('says why each run waits when a conversion had nothing else to do', () => {
    const start = parseJobStart({
      success: false,
      error: 'nothing was converted: every run waits for its light sheet',
      waiting: [{ index: 2, label: 'run_c', reason: 'its light sheet did not settle.' }],
    }, 'calibration apply');
    expect(start).toEqual({
      kind: 'refused',
      error: ['nothing was converted: every run waits for its light sheet', 'run_c: its light sheet did not settle.'].join('\n'),
    });
  });
  it('passes a refusal without waiting runs as it is, and a job id through', () => {
    expect(parseJobStart({ success: false, error: 'no model' }, 'x')).toEqual({ kind: 'refused', error: 'no model' });
    expect(parseJobStart({ success: true, job_id: 'a' }, 'x')).toEqual({ kind: 'started', jobId: 'a' });
  });
});
