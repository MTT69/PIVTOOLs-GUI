"use client";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useNumberField, type NumberFieldState, type UseNumberFieldOptions } from "@/hooks/useNumberField";
import type { NumberFieldRule } from "@/lib/numberField";

/** A field's error, shown under it. Renders nothing when the field reads. */
export function FieldError({ error }: { error: string | null | undefined }) {
  if (!error) return null;
  return <p role="alert" className="text-xs text-red-600 mt-1">{error}</p>;
}

interface NumberInputProps {
  id?: string;
  field: NumberFieldState;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}

/** The input of a `useNumberField` field, outlined red while in error, with the error under it. */
export function NumberInput({ id, field, className, placeholder, disabled, onKeyDown }: NumberInputProps) {
  return (
    <>
      <Input
        id={id}
        type="text"
        inputMode="decimal"
        value={field.value}
        onChange={field.onChange}
        onFocus={field.onFocus}
        onBlur={field.onBlur}
        onKeyDown={(e) => {
          field.onKeyDown(e);
          onKeyDown?.(e);
        }}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={field.error !== null}
        className={cn(className, field.error && "border-red-500")}
      />
      <FieldError error={field.error} />
    </>
  );
}

interface NumberFieldProps<R extends NumberFieldRule> extends UseNumberFieldOptions<R> {
  id?: string;
  className?: string;
  placeholder?: string;
  disabled?: boolean;
}

/** A config number field for places that render fields in a loop (one hook per field). */
export function NumberField<R extends NumberFieldRule>({ id, value, rule, onCommit, className, placeholder, disabled }: NumberFieldProps<R>) {
  const field = useNumberField({ value, rule, onCommit });
  return <NumberInput id={id} field={field} className={className} placeholder={placeholder} disabled={disabled} />;
}
