import { overrideProblems } from '@heimdall/schema';
import type { PricesRead } from '@heimdall/schema';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';

import { controlState } from '../lib/operator.ts';
import { NEW, updateModel } from '../lib/price-draft.ts';
import { modelItem, unlistedItem } from '../lib/price-items.ts';
import { OperatorControl, useOperator } from './operator.tsx';
import { TaskButtons, TaskDialog } from './patterns/task-dialog.tsx';
import { TextField } from './patterns/text-field.tsx';
import { CHANGE_PRICES } from './price-parts.tsx';
import { BUTTON_LOOKS } from './ui/button-look.ts';

// Asks for a model that no row lists, such as one that Sessions will use from
// tomorrow, and leads to its prices with the editor open for its first override.
export function PriceAnotherModel({ read }: { read: PricesRead }) {
  const navigate = useNavigate();
  const isUsable = controlState(useOperator().access, CHANGE_PRICES) === 'usable';
  const [isAsking, setAsking] = useState(false);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string>();
  const model = typed.trim();
  const isHeld = model === '' || !isUsable;
  const close = () => setAsking(false);
  const open = () => {
    if (isHeld) {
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
            type="button"
          >
            Price another model
          </button>
        )}
      </OperatorControl>
      <TaskDialog
        foot={
          <TaskButtons>
            <button className={BUTTON_LOOKS.quiet} onClick={close} type="button">
              Cancel
            </button>
            <button
              aria-disabled={isHeld}
              className={BUTTON_LOOKS.primary}
              onClick={open}
              type="button"
            >
              Price this model
            </button>
          </TaskButtons>
        }
        isOpen={isAsking}
        onClose={close}
        title="Price another model"
      >
        <form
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
