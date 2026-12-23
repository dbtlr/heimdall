import { overrideProblems } from '@heimdall/schema';
import type { PricesRead } from '@heimdall/schema';
import { useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { controlState, HUB_UNREACHABLE } from '../lib/operator.ts';
import { NEW, updateModel } from '../lib/price-draft.ts';
import { modelItem, OTHER_ITEM, priceAnchor, unlistedItem } from '../lib/price-items.ts';
import { useOperator } from './operator.tsx';
import { EditBar, Inspector, InspectorPart, RestBar } from './patterns/list-inspector.tsx';
import { TextField } from './patterns/text-field.tsx';
import { CHANGE_PRICES } from './price-parts.tsx';

// Names a model that no row lists, such as one that Sessions will use from
// tomorrow, and opens its own page with the form for its first override.
export function PriceOtherInspector({ back, read }: { back: ReactNode; read: PricesRead }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const navigate = useNavigate();
  const { access } = useOperator();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string>();
  const state = controlState(access, CHANGE_PRICES);
  const canUse = state === 'usable' || state === 'blocked';
  const model = typed.trim();
  useEffect(() => {
    // Every model's row stands between the link that opens this and the field.
    if (document.activeElement?.id === priceAnchor(OTHER_ITEM)) {
      heading.current?.focus({ preventScroll: true });
    }
  }, []);
  const leave = () => {
    void navigate({ params: { section: 'prices' }, search: {}, to: '/hub/settings/$section' });
  };
  const open = () => {
    const wrong = overrideProblems({ model }).find(({ part }) => part === 'model');
    if (wrong !== undefined) {
      setError(wrong.message);
      return;
    }
    updateModel(model, { made: undefined, open: NEW, refusal: undefined });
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
    <Inspector
      back={back}
      bar={
        canUse ? (
          <EditBar
            apply="Price this model"
            blocked={state === 'blocked' ? HUB_UNREACHABLE : undefined}
            canApply={model !== ''}
            draft={undefined}
            isPending={false}
            onApply={open}
            onClose={leave}
            onDiscard={leave}
            outcome={undefined}
          />
        ) : (
          <RestBar operation={CHANGE_PRICES} outcome={undefined} />
        )
      }
      heading={heading}
      title="Price another model"
    >
      <InspectorPart>
        {canUse ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (model !== '' && state === 'usable') {
                open();
              }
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
        ) : (
          <p>Only an approved browser can price another model.</p>
        )}
      </InspectorPart>
    </Inspector>
  );
}
