import { ENTER_AGAIN, SecretStateSchema } from '@heimdall/schema';
import type { DeliveryField, DeliverySecret } from '@heimdall/schema';
import { useRef, useState } from 'react';
import type { ReactNode } from 'react';

import { storedOf, takeOut, typeAddress, typeSecret } from '../lib/delivery-draft.ts';
import type { AddressField, DeliveryDrafting, DeliveryRead } from '../lib/delivery-draft.ts';
import { capitalized, draftedText, SECRET_NAMES } from '../lib/delivery-words.ts';
import { focusShown } from '../lib/focus-shown.ts';
import { standingOf } from '../lib/hub-settings.ts';
import { Literal, SecretText } from './delivery-parts.tsx';
import { LockedDraft, TEXT_BUTTON } from './limit-fields.tsx';
import { useInspectorHeading } from './patterns/list-inspector.tsx';
import { SourceLabel } from './patterns/source-label.tsx';
import { TextField } from './patterns/text-field.tsx';

// What a manager's lock left of a draft of `field`, with the way out of it.
export function LockedFieldDraft({
  drafting: { locked, task },
  field,
}: {
  drafting: DeliveryDrafting;
  field: DeliveryField;
}) {
  return locked.includes(field) ? (
    <LockedDraft onTakeOut={() => takeOut(field)}>{draftedText(field, task.draft)}</LockedDraft>
  ) : null;
}

// A value that is read here and changed elsewhere, where its field would be. `after`
// stands under it.
function Fixed({
  after,
  children,
  label,
  manager,
  why,
}: {
  after?: ReactNode;
  children: ReactNode;
  label: string;
  manager?: string | null | undefined;
  why?: string;
}) {
  return (
    <div className="min-w-0">
      <p className="pb-1 text-muted-foreground">{label}</p>
      <p className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1">
        {children}
        {manager != null && <SourceLabel manager={manager} source="set" />}
      </p>
      {why !== undefined && <p className="pt-1 text-xs text-muted-foreground">{why}</p>}
      {after}
    </div>
  );
}

function Address({
  drafting,
  error,
  field,
  hint,
  label,
  placeholder,
  read,
  why,
}: {
  drafting: DeliveryDrafting;
  error: string | undefined;
  field: AddressField;
  hint?: string;
  label: string;
  placeholder: string;
  read: DeliveryRead;
  // Why the address cannot be changed here, whoever manages it.
  why?: string | undefined;
}) {
  const { drafted, isSetup, task } = drafting;
  const stored = storedOf(read, field);
  const value = typeof stored?.value === 'string' ? stored.value : '';
  const manager = stored?.manager;
  if (manager != null || why !== undefined) {
    return (
      <Fixed
        after={<LockedFieldDraft drafting={drafting} field={field} />}
        label={label}
        manager={manager}
        {...(why !== undefined && { why })}
      >
        <Literal>{value}</Literal>
      </Fixed>
    );
  }
  const isDraft = drafted.includes(field);
  return (
    <TextField
      autoCapitalize="none"
      autoComplete="off"
      autoCorrect="off"
      data-delivery={field}
      error={error}
      fact={
        isDraft && !isSetup && value !== '' ? `${standingOf(read.version)}: ${value}` : undefined
      }
      hint={hint}
      inputMode="url"
      isDraft={isDraft}
      label={label}
      onChange={(text) => typeAddress(read, field, text)}
      placeholder={placeholder}
      spellCheck={false}
      value={task.draft?.typed[field] ?? value}
    />
  );
}

// Where a secret stands, under its field.
const secretHint = (
  secret: DeliverySecret,
  {
    isDraft,
    isOutdated,
    isSet,
    isSetup,
    isUnreadable,
    mustEnter,
  }: {
    isDraft: boolean;
    isOutdated: boolean;
    isSet: boolean;
    isSetup: boolean;
    isUnreadable: boolean;
    mustEnter: boolean;
  },
): string => {
  if (isDraft) {
    return 'Hidden as you type, and never shown after it is saved.';
  }
  if (isOutdated) {
    return `The server changed after you entered the ${SECRET_NAMES[secret]}, so enter it again.`;
  }
  if (isSetup) {
    return secret === 'topic'
      ? 'Hidden as you type, and never shown after it is saved.'
      : 'Needed only if the server asks for one.';
  }
  if (mustEnter) {
    return ENTER_AGAIN[secret];
  }
  if (isUnreadable) {
    return `The Hub cannot read the ${SECRET_NAMES[secret]} that is set. Enter it again.`;
  }
  return isSet
    ? `${secret === 'topic' ? 'A topic' : 'A token'} is set. Leave this empty to keep it.`
    : 'No token is set. Add one only if the server asks for it.';
};

function Secret({
  drafting,
  error,
  read,
  secret,
}: {
  drafting: DeliveryDrafting;
  error: string | undefined;
  read: DeliveryRead;
  secret: DeliverySecret;
}) {
  const { isSetup, outdated, task, toEnter } = drafting;
  const field = `channel.${secret}` as const;
  const stored = storedOf(read, field);
  const name = SECRET_NAMES[secret];
  // Whether the draft held one before this field was on the page. What was typed
  // is never shown again, so the field is empty and the page says that it has it.
  const [isKept, setKept] = useState(task.draft?.secrets[secret] !== undefined);
  const heading = useInspectorHeading();
  // Removing and keeping stand in one place, so focus passes from one to the other.
  const removal = useRef<HTMLButtonElement>(null);
  if (stored?.manager != null) {
    return (
      <Fixed
        after={<LockedFieldDraft drafting={drafting} field={field} />}
        label={capitalized(name)}
        manager={stored.manager}
      >
        <SecretText state={SecretStateSchema.safeParse(stored.value).data ?? null} />
      </Fixed>
    );
  }
  if (stored?.value === 'local_file') {
    return (
      <Fixed
        label={capitalized(name)}
        why="The Hub reads it there for each message. Startup configuration names the file."
      >
        <SecretText state="local_file" />
      </Fixed>
    );
  }
  const isOutdated = outdated.includes(secret);
  const entry = isOutdated ? undefined : task.draft?.secrets[secret];
  const isSet = stored?.value === 'set';
  if (entry?.text === null) {
    return (
      <Fixed label={capitalized(name)}>
        <b className="border-b border-dashed border-foreground font-semibold">
          Will be removed, once this applies
        </b>
        <button
          className={TEXT_BUTTON}
          onClick={() => {
            typeSecret(read, secret, undefined);
            focusShown(removal, heading);
          }}
          ref={removal}
          type="button"
        >
          Keep the token
        </button>
      </Fixed>
    );
  }
  let label = `New ${name}`;
  if (isSetup) {
    label = secret === 'topic' ? 'Topic' : 'Access token, optional';
  } else if (!isSet) {
    label = capitalized(name);
  }
  return (
    <div className="min-w-0">
      <TextField
        autoCapitalize="none"
        // A browser offers to save what looks like a sign-in.
        autoComplete="new-password"
        autoCorrect="off"
        data-delivery={field}
        error={error}
        hint={secretHint(secret, {
          isDraft: entry !== undefined,
          isOutdated,
          isSet,
          isSetup,
          isUnreadable: read.unreadable.includes(secret),
          mustEnter: toEnter.includes(secret),
        })}
        isDraft={entry !== undefined}
        fact={
          isKept && entry !== undefined
            ? `A new ${name} is entered and not applied. Type here to replace it.`
            : undefined
        }
        label={label}
        onChange={(text) => {
          setKept(false);
          typeSecret(read, secret, text);
        }}
        spellCheck={false}
        type="password"
      />
      {secret === 'token' && isSet && (
        <button
          className={`${TEXT_BUTTON} -ml-2`}
          onClick={() => {
            typeSecret(read, 'token', null);
            focusShown(removal, heading);
          }}
          ref={removal}
          type="button"
        >
          Remove the token
        </button>
      )}
    </div>
  );
}

// The fields of the channel. `errors` are the words under each one that the last
// attempt was refused for.
export function DeliveryFields({
  drafting,
  errors,
  read,
}: {
  drafting: DeliveryDrafting;
  errors: ReadonlyMap<string, string>;
  read: DeliveryRead;
}) {
  const isLocal = read.stored.some(({ value }) => value === 'local_file');
  const shared = { drafting, read };
  return (
    <div className="grid items-start gap-x-4 gap-y-4 sm:grid-cols-2">
      <Address
        {...shared}
        error={errors.get('channel.server')}
        field="channel.server"
        label="ntfy server"
        placeholder="https://"
        why={
          isLocal && storedOf(read, 'channel.server')?.manager == null
            ? 'The local file is for this server alone. To change it, use heimdall-hub delivery set or a configuration document.'
            : undefined
        }
      />
      <Address
        {...shared}
        error={errors.get('dashboard')}
        field="dashboard"
        hint="Opens from the link in each message."
        label="Dashboard address"
        placeholder="https://"
      />
      {(['topic', 'token'] as const).map((secret) => (
        // A new key empties the field, once the Hub has what it held.
        <Secret
          {...shared}
          error={errors.get(`channel.${secret}`)}
          key={`${secret} ${String(drafting.task.rounds[secret])}`}
          secret={secret}
        />
      ))}
    </div>
  );
}
