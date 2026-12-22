import type { ReactNode, RefObject } from 'react';

import type { Sent } from '../../lib/operator.ts';
import { OperatorControl } from '../operator.tsx';
import { BUTTON_LOOKS } from '../ui/button-look.ts';
import { Confirmation, useConfirmation } from './confirmation.tsx';
import { SourceLabel } from './source-label.tsx';

// One lock that a manager holds, in the "Managed settings" part of an inspector,
// with the way for an approved device to end it. `children` say what stays and what
// would lock it again. `heading` takes the focus once the row has gone.
export function SettingLock<T>({
  children,
  heading,
  label,
  manager,
  name,
  onRelease,
  value,
}: {
  children: ReactNode;
  heading: RefObject<HTMLHeadingElement | null>;
  label: string;
  manager: string;
  // What a sentence calls it, as in "Release the delivery channel from fleet-1?".
  name: string;
  onRelease: () => Promise<Sent<T>>;
  value?: ReactNode;
}) {
  const asked = useConfirmation();
  return (
    <li className="py-1">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="wrap-anywhere">{label}</span>
          {value !== undefined && <b className="font-semibold wrap-anywhere">{value}</b>}
          <SourceLabel manager={manager} source="set" />
        </span>
        <OperatorControl operation="release_setting">
          {(blocked) => (
            <button
              {...asked.trigger}
              className={BUTTON_LOOKS.quiet}
              disabled={blocked !== undefined}
            >
              Release<span className="sr-only"> {name}</span>
            </button>
          )}
        </OperatorControl>
      </div>
      <Confirmation
        asked={asked}
        className="mt-2 mb-3 rounded-lg border p-3"
        confirm="Release the lock"
        isDestructive={false}
        onConfirm={onRelease}
        returnTo={heading}
        title={`Release ${name} from ${manager}?`}
      >
        {children}
      </Confirmation>
    </li>
  );
}
