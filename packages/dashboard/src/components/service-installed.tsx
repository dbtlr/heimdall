import { whenAt } from '../lib/phrase.ts';
import type { ServiceDetail } from '../server/service-detail-types.ts';
import { DateTime } from './date-time.tsx';

// The result of comparing the installed version with the upstream's releases.
function UpdateFact({ now, status }: { now: number; status: ServiceDetail['update']['status'] }) {
  if (status === undefined) {
    return null;
  }
  let fact;
  if (status.kind === 'current') {
    fact = 'Up to date';
  } else if (status.kind === 'unreadable') {
    fact = (
      <>
        Version <span className="font-mono">{status.version}</span> can&apos;t be compared
      </>
    );
  } else {
    fact = (
      <>
        Update <span className="font-mono">{status.version}</span>
        {status.source === 'upstream'
          ? status.since !== undefined && (
              <>
                {' '}
                · available since <DateTime at={status.since} format="dated" now={now} />
              </>
            )
          : ` · from the ${status.source} check`}
      </>
    );
  }
  return <p className="mt-1 text-sm text-muted-foreground wrap-anywhere">{fact}</p>;
}

// The Hub's failure reasons mostly end a sentence already.
const sentence = (text: string) => (/[.!?]$/u.test(text) ? text : `${text}.`);

// Available updates and check failures are facts, independent of Service status.
export function UpdateLines({ now, update }: { now: number; update: ServiceDetail['update'] }) {
  const { failure, status } = update;
  return (
    <>
      <UpdateFact now={now} status={status} />
      {failure !== undefined && (
        <p className="mt-1 text-sm text-muted-foreground wrap-anywhere">
          Last check failed <DateTime {...whenAt(failure.at, now)} />: {sentence(failure.reason)}{' '}
          {failure.succeededAt === null ? (
            'It has never succeeded.'
          ) : (
            <>
              Last succeeded <DateTime {...whenAt(failure.succeededAt, now)} />.
            </>
          )}
        </p>
      )}
    </>
  );
}
