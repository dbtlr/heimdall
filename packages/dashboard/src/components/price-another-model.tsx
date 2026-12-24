import { overrideProblems } from '@heimdall/schema';
import type { PricesRead } from '@heimdall/schema';
import { useNavigate } from '@tanstack/react-router';
import { useId, useRef, useState } from 'react';

import { controlState } from '../lib/operator.ts';
import { NEW, updateModel } from '../lib/price-draft.ts';
import { modelItem, unlistedItem } from '../lib/price-items.ts';
import { FormFoot } from './form-foot.tsx';
import { OperatorControl, useOperator } from './operator.tsx';
import { TaskDialog } from './patterns/task-dialog.tsx';
import { TextField } from './patterns/text-field.tsx';
import { CHANGE_PRICES } from './price-parts.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

// Asks for a model that no row lists, such as one that Sessions will use from
// tomorrow, and leads to its prices with the editor open for its first override.
export function PriceAnotherModel({ read }: { read: PricesRead }) {
  const navigate = useNavigate();
  const form = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const isUsable = controlState(useOperator().access, CHANGE_PRICES) === 'usable';
  const [isAsking, setAsking] = useState(false);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string>();
  const model = typed.trim();
  const close = () => setAsking(false);
  const open = () => {
    if (model === '' || !isUsable) {
      return;
    }
    const wrong = overrideProblems({ model }).find(({ part }) => part === 'model');
    if (wrong !== undefined) {
      setError(wrong.message);
      return;
    }
    close();
    updateModel(model, { open: NEW, refusal: undefined });
    void navigate({
      params: { section: 'prices' },
      search: {
        item: read.models.some((each) => each.model === model)
          ? modelItem(model)
          : unlistedItem(model),
      },
      to: '/hub/settings/$section',
    });
  };
  return (
    <>
      <OperatorControl operation={CHANGE_PRICES}>
        {(blocked) => (
          <button
            aria-haspopup="dialog"
            className={BUTTON_LOOKS.quiet}
            disabled={blocked !== undefined}
            onClick={() => {
              setTyped('');
              setError(undefined);
              setAsking(true);
            }}
            ref={trigger}
            type="button"
          >
            Price another model
          </button>
        )}
      </OperatorControl>
      <TaskDialog
        foot={
          <FormFoot
            form={form}
            isHeld={model === ''}
            isPending={false}
            onClose={close}
            operation={CHANGE_PRICES}
            outcome={undefined}
            send="Price this model"
          />
        }
        isOpen={isAsking}
        onClose={close}
        returnTo={[trigger]}
        title="Price another model"
      >
        <form
          id={form}
          onSubmit={(event) => {
            event.preventDefault();
            open();
          }}
        >
          <TextField
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            data-price="model"
            error={error}
            hint="The exact id that a Session’s requests show, without a date at the end. The list has every model that Sessions used."
            label="Model id"
            onChange={(text) => {
              setTyped(text);
              setError(undefined);
            }}
            spellCheck={false}
            value={typed}
          />
        </form>
      </TaskDialog>
    </>
  );
}
