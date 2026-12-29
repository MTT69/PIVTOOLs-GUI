import { describe, expect, it } from 'vitest';
import { parseJobStart } from './applyJob';

describe('parseJobStart', () => {
  it('says why each run waits when a conversion had nothing else to do', () => {
    const start = parseJobStart({
      success: false,
      error: 'nothing was converted: every run waits for its light sheet',
      waiting: [{ index: 2, label: 'run_c', reason: 'its light sheet did not settle.' }],
    }, 'calibration apply');
    expect(start).toEqual({
      kind: 'refused',
      error: 'nothing was converted: every run waits for its light sheet\nrun_c: its light sheet did not settle.',
    });
  });
  it('passes a refusal without waiting runs as it is, and a job id through', () => {
    expect(parseJobStart({ success: false, error: 'no model' }, 'x')).toEqual({ kind: 'refused', error: 'no model' });
    expect(parseJobStart({ success: true, job_id: 'a' }, 'x')).toEqual({ kind: 'started', jobId: 'a' });
  });
});
