import { alertBody, alertTitle } from '@heimdall/schema';
import type { DeliverySecret, SecretState } from '@heimdall/schema';
import type { ReactNode } from 'react';

import type { DeliveryDrafting, DeliveryRead } from '../lib/delivery-draft.ts';
import { hostOf, originsOf } from '../lib/delivery-words.ts';
import { SourceLabel } from './patterns/source-label.tsx';

export const CHANGE_DELIVERY = 'change_delivery_settings';

export const Literal = ({ children }: { children: ReactNode }) => (
  <span className="font-mono wrap-anywhere">{children}</span>
);

// A short label and its value on one line that wraps.
export const Reading = ({ children, label }: { children: ReactNode; label: string }) => (
  <p>
    <span className="mr-1 text-muted-foreground">{label}</span> {children}
  </p>
);

const SECRET_WORDS: Record<SecretState, string> = {
  local_file: 'In a file on the Hub’s System',
  not_set: 'Not set',
  set: 'Set',
};
export const SecretText = ({
  isUnreadable = false,
  state,
}: {
  isUnreadable?: boolean;
  state: SecretState | null;
}) => {
  if (state === null) {
    return 'Unknown';
  }
  return isUnreadable ? 'Set, and unreadable on the Hub’s System' : SECRET_WORDS[state];
};

// What a draft would change, in place of what is in use.
const Drafted = ({ children }: { children: ReactNode }) => (
  <>
    <b className="border-b border-dashed border-foreground font-semibold wrap-anywhere">
      {children}
    </b>
    , once this applies
  </>
);

function Row({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="gap-x-3 sm:flex">
      <dt className="flex-none text-muted-foreground sm:w-28">{label}</dt>
      <dd className="min-w-0 wrap-anywhere">{children}</dd>
    </div>
  );
}

const EXAMPLE = {
  body: alertBody('35.0 GB free of 500.0 GB (7.0%).', 0),
  title: alertTitle({ kind: 'low_disk', subject: '/srv', system: 'server-2' }),
};

const topicText = (
  state: SecretState | null,
  { isDrafted, isMissing }: { isDrafted: boolean; isMissing: boolean },
) => {
  if (isDrafted) {
    return 'the new topic';
  }
  if (isMissing) {
    return 'a topic still to enter';
  }
  return state === 'local_file' ? 'the topic in the local file' : 'the topic that is set';
};

// Where the next alert goes and what it says, in the Hub's own words. Only a value
// that could be sent changes it; one that could not, or that a manager has locked
// since, leaves the active one.
export function NextAlert({
  drafting: { drafted, input, isSetup, locked, problems, toEnter },
  isEditing,
  read,
}: {
  drafting: DeliveryDrafting;
  isEditing: boolean;
  read: DeliveryRead;
}) {
  const isDrafted = (field: DeliveryDrafting['drafted'][number]) =>
    isEditing &&
    drafted.includes(field) &&
    !locked.includes(field) &&
    !problems.some((each) => each.kind === 'value' && each.field === field);
  const server = isDrafted('channel.server') ? input.channel?.server : undefined;
  const dashboard = isDrafted('dashboard') ? input.dashboard : undefined;
  const opens = dashboard ?? read.dashboard;
  const isTopicDrafted = isDrafted('channel.topic');
  const isTokenDrafted = isDrafted('channel.token');
  // A new server, or a secret the Hub cannot read, leaves one that is set unused.
  const isMissing = (secret: DeliverySecret) =>
    (isEditing && toEnter.includes(secret)) || read.unreadable.includes(secret);
  const topic = topicText(read.topic, {
    isDrafted: isTopicDrafted,
    isMissing: isMissing('topic'),
  });
  let signsIn: ReactNode = 'no access token';
  if (isTokenDrafted) {
    signsIn = (
      <Drafted>{input.channel?.token === null ? 'no access token' : 'the new token'}</Drafted>
    );
  } else if (isMissing('token')) {
    signsIn = 'a token still to enter';
  } else if (read.token === 'set') {
    signsIn = 'the token that is set';
  } else if (read.token === 'local_file') {
    signsIn = 'the token in the local file';
  }
  const labels = isEditing
    ? []
    : originsOf(read, ['channel.server', 'channel.topic', 'channel.token', 'dashboard']);
  const isOn = read.on === true;
  let heading = 'What the next alert looks like';
  if (!isOn) {
    heading = isSetup
      ? 'What an alert will look like'
      : 'What an alert looks like once delivery is on';
  }
  return (
    <div className="space-y-2.5">
      <h3 className="font-semibold">{heading}</h3>
      {!isSetup && (
        <dl className="space-y-1.5">
          <Row label={isOn ? 'Next alert goes to' : 'Alerts go to'}>
            {server === undefined && !isTopicDrafted ? (
              <>
                {hostOf(read.server ?? '')}, on {topic}
              </>
            ) : (
              <Drafted>
                {hostOf(server ?? read.server ?? '')}, on {topic}
              </Drafted>
            )}
          </Row>
          <Row label="Signs in with">{signsIn}</Row>
        </dl>
      )}
      {labels.length > 0 && (
        <p className="flex flex-wrap gap-1">
          {labels.map((origin) => (
            <SourceLabel key={`${origin.of ?? ''} ${origin.manager ?? ''}`} {...origin} />
          ))}
        </p>
      )}
      <div className="max-w-[26rem] space-y-0.5 rounded-xl border bg-background px-3.5 py-3">
        <p className="text-sm font-semibold">{EXAMPLE.title}</p>
        <p>{EXAMPLE.body}</p>
        <p className="text-muted-foreground">
          {opens === null ? (
            'Opens the dashboard'
          ) : (
            <>
              Opens {dashboard === undefined ? hostOf(opens) : <Drafted>{hostOf(opens)}</Drafted>}
            </>
          )}
        </p>
      </div>
      {!isOn && (
        <p className="text-muted-foreground">
          Alerts that are already open can send as soon as delivery is on.
        </p>
      )}
    </div>
  );
}
