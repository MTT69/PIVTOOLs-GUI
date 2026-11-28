import { useState, useEffect, useRef, useCallback } from 'react';
import { numberFieldText, parseNumberField, steppedFieldText, type NumberFieldRule, type NumberFieldValue } from '@/lib/numberField';

/**
 * What a commit did with the value: `true` when it is now the setting's value (saved, or held
 * by the caller until a later save), `false` when it was not taken (a refused save shows its
 * own error), and the field goes back to the saved value. A commit never rejects.
 */
export type CommitOutcome = boolean | Promise<boolean>;

export interface UseNumberFieldOptions<R extends NumberFieldRule> {
  /** The setting's saved value; `null` shows a blank field (the automatic value). */
  value: number | null | undefined;
  rule: R;
  /** Called on blur with the value the field reads as. Never called while the field is in error. */
  onCommit: (value: NumberFieldValue<R>) => CommitOutcome;
}

export interface NumberFieldState {
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onFocus: () => void;
  onBlur: () => void;
  /** Arrow up and down step a kernel size from odd size to odd size (`steppedFieldText`); other fields ignore them. */
  onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  /** The error to show beside the field; `null` when the text reads. */
  error: string | null;
}

/**
 * A config number field. The text is the user's while they edit; on blur it is read with
 * `parseNumberField` and either committed or kept on screen with its error, saving nothing.
 * The saved value replaces the text while the field is not being edited, and when a commit
 * was not taken (a refused save), so the field never shows a value that was not saved.
 */
export function useNumberField<R extends NumberFieldRule>({ value, rule, onCommit }: UseNumberFieldOptions<R>): NumberFieldState {
  const [text, setText] = useState<string>(numberFieldText(value));
  const [error, setError] = useState<string | null>(null);
  const isEditingRef = useRef(false);
  // The saved value when a commit answers, which may be a render after the blur.
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => {
    if (isEditingRef.current) return;
    setText(numberFieldText(value));
    setError(null);
  }, [value]);

  const onChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    setText(e.target.value);
    setError(null);
  }, []);

  const onFocus = useCallback(() => {
    isEditingRef.current = true;
  }, []);

  const onBlur = useCallback(() => {
    isEditingRef.current = false;
    const parsed = parseNumberField(text, rule);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setError(null);
    void Promise.resolve(onCommit(parsed.value as NumberFieldValue<R>)).then((taken) => {
      // A refusal answered while the user is typing again leaves their new text alone.
      if (!taken && !isEditingRef.current) setText(numberFieldText(valueRef.current));
    });
  }, [text, rule, onCommit]);

  const onKeyDown = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const stepped = steppedFieldText(text, e.key === 'ArrowUp' ? 1 : -1, rule);
    if (stepped === null) return;
    // Stepped text is committed on blur, like typed text.
    e.preventDefault();
    setText(stepped);
    setError(null);
  }, [text, rule]);

  return { value: text, onChange, onFocus, onBlur, onKeyDown, error };
}
