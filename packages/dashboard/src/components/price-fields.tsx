import type { StoredOverride } from '@heimdall/schema';

import type { standingOf } from '../lib/hub-settings.ts';
import { capitalized } from '../lib/limit-words.ts';
import { isSameText, textsOf } from '../lib/price-draft.ts';
import type { OverrideDraft, OverridePart, OverrideTexts } from '../lib/price-draft.ts';
import { TextField } from './patterns/text-field.tsx';

type Spec = {
  hint?: string;
  label: string;
  mode: 'decimal' | 'numeric' | 'text';
  part: OverridePart;
  placeholder?: string;
  unit?: string;
};

const WHERE: readonly Spec[] = [
  { label: 'From, UTC day', mode: 'text', part: 'validFrom', placeholder: '2026-07-01' },
  {
    hint: 'Empty covers all prompts.',
    label: 'Prompts over',
    mode: 'numeric',
    part: 'promptOver',
    placeholder: 'All prompts',
    unit: 'tokens',
  },
];
const NO_PRICE = 'No price';
const PRICES: readonly Spec[] = [
  { label: 'Input', mode: 'decimal', part: 'input' },
  { label: 'Output', mode: 'decimal', part: 'output' },
  { label: 'Cache read', mode: 'decimal', part: 'cacheRead', placeholder: NO_PRICE },
  { label: 'Cache write, 5 min', mode: 'decimal', part: 'cacheWrite5m', placeholder: NO_PRICE },
  { label: 'Cache write, 1 h', mode: 'decimal', part: 'cacheWrite1h', placeholder: NO_PRICE },
  { label: 'Context window', mode: 'numeric', part: 'contextWindow', unit: 'tokens' },
];

// The fields of one override. `texts` are what they hold and `draft` what a person
// began, or undefined while nothing is typed.
export function PriceFields({
  draft,
  errors,
  onType,
  standing,
  stored,
  texts,
}: {
  draft: OverrideDraft | undefined;
  errors: ReadonlyMap<string, string>;
  onType: (part: OverridePart, text: string) => void;
  // What to call the stored values: active, or stored while a change is pending.
  standing: ReturnType<typeof standingOf>;
  // The override as the Hub stores it now, or undefined for a new one.
  stored: StoredOverride | undefined;
  texts: OverrideTexts;
}) {
  const now = stored === undefined ? undefined : textsOf(stored);
  const field = ({ hint, label, mode, part, placeholder, unit }: Spec) => {
    const isDraft =
      draft !== undefined &&
      (now === undefined ? texts[part].trim() !== '' : !isSameText(part, texts[part], now[part]));
    return (
      <TextField
        autoComplete="off"
        data-price={part}
        error={errors.get(part)}
        fact={
          isDraft && now !== undefined
            ? `${capitalized(standing)}: ${now[part] === '' ? (placeholder ?? 'none').toLowerCase() : now[part]}`
            : undefined
        }
        hint={hint}
        inputMode={mode}
        isDraft={isDraft}
        key={part}
        label={label}
        onChange={(text) => onType(part, text)}
        placeholder={placeholder}
        spellCheck={false}
        unit={unit}
        value={texts[part]}
        {...(unit !== undefined && { inputClassName: 'pr-16' })}
      />
    );
  };
  return (
    <>
      <div className="grid items-start gap-3 sm:grid-cols-2">{WHERE.map(field)}</div>
      <div className="grid grid-cols-2 items-start gap-3">{PRICES.map(field)}</div>
      <p className="text-xs text-muted-foreground">
        Prices in dollars per million tokens. A request that uses a price left empty is unpriced.
      </p>
    </>
  );
}
