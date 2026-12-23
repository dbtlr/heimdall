import type { ComponentProps, ReactNode } from 'react';

import { cn } from '../../lib/utils.ts';
import { Field, FieldDescription, FieldError, FieldLabel, Input } from '../ui/field.tsx';
import { StatusLabel } from './status-label.tsx';

// One line of text with a visible label, a hint, and what is wrong with it. An
// error takes the hint's place and is read out when it appears. It uses the
// warning mark: red stays with an alert. The feature owns the value and clears
// `error` when it changes. It takes no `name`: a form sent before the page
// hydrates would put a named value, such as a code, in the URL. `unit` follows the
// value inside the field. A dashed edge marks a `isDraft` value, which is not
// applied, and `fact` says what is true whatever is typed: it stays above an error.
// `isInline` puts the label before the field and `fact` after it, for a short value
// that reads as part of a sentence. `isRefused` marks a field whose error stands beside it, not under it. A field for
// a secret leaves out `value`: it keeps its own text, which then never reaches the
// markup, and a new `key` empties it.
export function TextField({
  className,
  error,
  fact,
  hint,
  inputClassName,
  isDraft = false,
  isInline = false,
  isRefused = false,
  label,
  onChange,
  unit,
  value,
  ...input
}: Omit<
  ComponentProps<typeof Input>,
  'className' | 'defaultValue' | 'name' | 'onChange' | 'onValueChange' | 'value'
> & {
  className?: string;
  error?: string | undefined;
  fact?: ReactNode;
  hint?: ReactNode;
  inputClassName?: string;
  isDraft?: boolean;
  isInline?: boolean;
  isRefused?: boolean;
  label: ReactNode;
  onChange: (value: string) => void;
  unit?: string | undefined;
  value?: string | undefined;
}) {
  const isInvalid = error !== undefined || isRefused;
  const control = (
    <Input
      {...input}
      className={cn(
        isDraft && 'border-dashed border-foreground font-semibold',
        isInvalid && 'border-status-serious',
        unit !== undefined && 'pr-12',
        inputClassName,
      )}
      onValueChange={onChange}
      {...(value !== undefined && { value })}
    />
  );
  const labelled = (
    <>
      <FieldLabel {...(isInline && { className: 'pb-0 text-foreground' })}>{label}</FieldLabel>
      {unit === undefined ? (
        control
      ) : (
        <div className="relative">
          {control}
          <FieldDescription className="pointer-events-none absolute inset-y-0 right-3 flex items-center pt-0 text-[13px]">
            {unit}
          </FieldDescription>
        </div>
      )}
    </>
  );
  return (
    <Field {...(className !== undefined && { className })} {...(isInvalid && { invalid: true })}>
      {isInline ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-2">{labelled}</div>
          {fact !== undefined && (
            <FieldDescription className="pt-0 text-[13px]">{fact}</FieldDescription>
          )}
        </div>
      ) : (
        <>
          {labelled}
          {fact !== undefined && <FieldDescription>{fact}</FieldDescription>}
        </>
      )}
      {hint !== undefined && !isInvalid && <FieldDescription>{hint}</FieldDescription>}
      <div aria-live="polite">
        {error !== undefined && (
          <FieldError className="pt-1 text-[13px]" match>
            <StatusLabel mark="warning">{error}</StatusLabel>
          </FieldError>
        )}
      </div>
    </Field>
  );
}
