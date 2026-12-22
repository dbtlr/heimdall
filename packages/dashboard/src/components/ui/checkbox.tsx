import { Checkbox as SdkCheckbox, CheckboxIndicator } from '@ui-sdk/react/checkbox';
import { Check } from 'lucide-react';
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils.ts';

// A choice that is on or off, 18 px in a row that makes the target. Put it in a
// `Field` with a label that covers the row. Checked, it fills with the selection
// color and shows a check, so it reads without color.
export function Checkbox({ className, ...props }: ComponentProps<typeof SdkCheckbox>) {
  return (
    <SdkCheckbox
      className={cn(
        'flex size-[18px] flex-none items-center justify-center rounded border-[1.5px] border-dim bg-background focus-visible:outline-2 focus-visible:outline-offset-2 data-checked:border-select data-checked:bg-select data-disabled:border-border',
        className,
      )}
      {...props}
    >
      <CheckboxIndicator>
        <Check aria-hidden="true" className="size-3.5 text-on-fill" strokeWidth={3} />
      </CheckboxIndicator>
    </SdkCheckbox>
  );
}
