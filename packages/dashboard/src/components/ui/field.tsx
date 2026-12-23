import {
  Field as SdkField,
  FieldDescription as SdkFieldDescription,
  FieldError as SdkFieldError,
  FieldLabel as SdkFieldLabel,
} from '@ui-sdk/react/field';
import { Input as SdkInput } from '@ui-sdk/react/input';
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils.ts';

// A form control with its label, hint and error. The primitive ties them
// together, so the label names the control and the rest describe it.
export function Field({ className, ...props }: ComponentProps<typeof SdkField>) {
  return <SdkField className={cn('flex flex-col', className)} {...props} />;
}

export function FieldLabel({ className, ...props }: ComponentProps<typeof SdkFieldLabel>) {
  return (
    <SdkFieldLabel className={cn('pb-1 text-[13px] text-muted-foreground', className)} {...props} />
  );
}

export function FieldDescription({
  className,
  ...props
}: ComponentProps<typeof SdkFieldDescription>) {
  return (
    <SdkFieldDescription
      className={cn('pt-1 text-xs text-muted-foreground', className)}
      {...props}
    />
  );
}

export function FieldError(props: ComponentProps<typeof SdkFieldError>) {
  return <SdkFieldError {...props} />;
}

// One line of text on the page's surface, with an edge of at least 3:1. Below
// 1024 px it is 16 px, since iOS zooms the page into a smaller field.
export function Input({ className, ...props }: ComponentProps<typeof SdkInput>) {
  return (
    <SdkInput
      className={cn(
        'min-h-11 w-full min-w-0 rounded-lg border border-dim bg-background px-3 text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-1 disabled:border-border disabled:bg-transparent disabled:text-muted-foreground lg:text-sm',
        className,
      )}
      {...props}
    />
  );
}
