import { useState } from 'react';

import { cn } from '../../lib/utils.ts';
import { Field, FieldDescription, FieldLabel } from '../ui/field.tsx';
import { Radio, RadioGroup } from '../ui/radio.tsx';
import { SegmentedControl, SegmentedControlItem } from '../ui/segmented-control.tsx';

export type ChoiceOption<T extends string> = { hint?: string; label: string; value: T };

// One local view out of a few, such as what a list shows. The feature owns the
// value and decides whether it lives in the URL. A shareable range uses router
// links instead; see the range picker. The choice shows at once while a
// navigation carries it into the URL, then follows `value` again. Options with a
// `hint` need explaining, so they stand one under another, each beside its radio.
export function ExclusiveChoice<T extends string>({
  className,
  label,
  onChange,
  options,
  value,
}: {
  className?: string;
  label: string;
  onChange: (value: T) => void;
  options: readonly ChoiceOption<T>[];
  value: T;
}) {
  const [shown, setShown] = useState(value);
  const [given, setGiven] = useState(value);
  if (given !== value) {
    setGiven(value);
    setShown(value);
  }
  const choose = (next: unknown) => {
    const option = options.find((candidate) => candidate.value === next);
    if (option !== undefined) {
      setShown(option.value);
      onChange(option.value);
    }
  };
  if (options.some(({ hint }) => hint !== undefined)) {
    return (
      <RadioGroup
        aria-label={label}
        className={cn('space-y-1', className)}
        onValueChange={choose}
        value={shown}
      >
        {options.map((option) => (
          <Field className="relative min-h-11 flex-row gap-3 py-2" key={option.value}>
            <Radio className="mt-0.5" value={option.value} />
            <div className="min-w-0">
              <FieldLabel
                className={cn(
                  'block pb-0 text-sm text-foreground after:absolute after:inset-0',
                  option.value === shown && 'font-semibold',
                )}
              >
                {option.label}
              </FieldLabel>
              <FieldDescription className="pt-0.5">{option.hint}</FieldDescription>
            </div>
          </Field>
        ))}
      </RadioGroup>
    );
  }
  return (
    <SegmentedControl
      className={className ?? ''}
      label={label}
      onValueChange={choose}
      value={shown}
    >
      {options.map((option) => (
        <SegmentedControlItem key={option.value} value={option.value}>
          {option.label}
        </SegmentedControlItem>
      ))}
    </SegmentedControl>
  );
}
