import type { ComponentProps, ReactNode } from 'react';

import { Field, FieldDescription, FieldError, FieldLabel, Input } from '../ui/field.tsx';
import { StatusLabel } from './status-label.tsx';

// One line of text with a visible label, a hint, and what is wrong with it. An
// error takes the hint's place and is read out when it appears. It uses the
// warning mark: red stays with an alert. The feature owns the value and clears
// `error` when it changes. It takes no `name`: a form sent before the page
// hydrates would put a named value, such as a code, in the URL.
export function TextField({
  className,
  error,
  hint,
  inputClassName,
  label,
  onChange,
  value,
  ...input
}: Omit<
  ComponentProps<typeof Input>,
  'className' | 'defaultValue' | 'name' | 'onChange' | 'onValueChange' | 'value'
> & {
  className?: string;
  error?: string | undefined;
  hint?: ReactNode;
  inputClassName?: string;
  label: ReactNode;
  onChange: (value: string) => void;
  value: string;
}) {
  const isInvalid = error !== undefined;
  return (
    <Field {...(className !== undefined && { className })} {...(isInvalid && { invalid: true })}>
      <FieldLabel>{label}</FieldLabel>
      <Input
        {...input}
        {...(inputClassName !== undefined && { className: inputClassName })}
        onValueChange={onChange}
        value={value}
      />
      {hint !== undefined && !isInvalid && <FieldDescription>{hint}</FieldDescription>}
      <div aria-live="polite">
        {isInvalid && (
          <FieldError className="pt-1 text-[13px]" match>
            <StatusLabel mark="warning">{error}</StatusLabel>
          </FieldError>
        )}
      </div>
    </Field>
  );
}
