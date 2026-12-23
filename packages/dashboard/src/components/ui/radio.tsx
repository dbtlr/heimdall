import {
  RadioIndicator,
  Radio as SdkRadio,
  RadioGroup as SdkRadioGroup,
} from '@ui-sdk/react/radio';
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils.ts';

// One choice out of a few that need explaining, as a radio group with a single tab
// stop. Put each `Radio` in a `Field` with a label that covers its row.
export const RadioGroup = (props: ComponentProps<typeof SdkRadioGroup>) => (
  <SdkRadioGroup {...props} />
);

// An 18 px ring in a row that makes the target. Checked, it takes the selection
// color and a dot, so it reads without color.
export function Radio({ className, ...props }: ComponentProps<typeof SdkRadio>) {
  return (
    <SdkRadio
      className={cn(
        'flex size-[18px] flex-none items-center justify-center rounded-full border-[1.5px] border-dim bg-background focus-visible:outline-2 focus-visible:outline-offset-2 data-checked:border-select data-disabled:border-border',
        className,
      )}
      {...props}
    >
      <RadioIndicator>
        <span aria-hidden="true" className="block size-2.5 rounded-full bg-select" />
      </RadioIndicator>
    </SdkRadio>
  );
}
