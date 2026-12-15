import { useState } from 'react';

import { SegmentedControl, SegmentedControlItem } from '../ui/segmented-control.tsx';

export type ChoiceOption<T extends string> = { label: string; value: T };

// One local view out of a few, such as what a list shows. The feature owns the
// value and decides whether it lives in the URL. A shareable range uses router
// links instead; see the range picker. The choice shows at once while a
// navigation carries it into the URL, then follows `value` again.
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
  return (
    <SegmentedControl
      className={className ?? ''}
      label={label}
      onValueChange={(next) => {
        const option = options.find((candidate) => candidate.value === next);
        if (option !== undefined) {
          setShown(option.value);
          onChange(option.value);
        }
      }}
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
