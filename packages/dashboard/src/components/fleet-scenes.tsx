import { GUIDE } from '../lib/guides.ts';
import { listNames } from '../lib/phrase.ts';
import type { EmptyFleet } from '../lib/unpaired.ts';
import { KeeperScene, SceneGuide, SceneLink } from './keeper-scene.tsx';

// The paired Systems by name, up to three, or by count.
const pairedNames = (names: readonly string[]) =>
  names.length <= 3 ? listNames(names) : `${String(names.length)} Systems`;

// The overview, or a System's page, with no readings to show: the keeper
// lights the way to a first System, looks out at the history unpaired Systems
// left, or listens for a paired System's first Report. `current` names the
// System whose page shows it, which needs no link to itself. `heading` is the
// title's level on the page.
export function EmptyFleetScene({
  current,
  empty,
  heading = 'h1',
}: {
  current?: string;
  empty: EmptyFleet;
  heading?: 'h1' | 'h2';
}) {
  if (empty.kind === 'setup') {
    return (
      <KeeperScene
        actions={<SceneGuide href={GUIDE.pair}>View setup guide</SceneGuide>}
        heading={heading}
        pose="light"
        title="Welcome to Heimdall"
      >
        <p>Pair your first System to start seeing its health and activity here.</p>
      </KeeperScene>
    );
  }
  if (empty.kind === 'history') {
    return (
      <KeeperScene
        actions={
          <>
            <SceneLink to="/activity">View saved history</SceneLink>
            <SceneGuide href={GUIDE.pair}>Pair a System</SceneGuide>
          </>
        }
        heading={heading}
        pose="look"
        title="No Systems paired"
      >
        <p>You can still view activity for unpaired Systems.</p>
      </KeeperScene>
    );
  }
  const [only] = empty.names.length === 1 && empty.names[0] !== current ? empty.names : [];
  const one = empty.names.length === 1;
  return (
    <KeeperScene
      actions={
        <>
          {only !== undefined && (
            <SceneLink params={{ name: only }} to="/systems/$name">
              View {only}
            </SceneLink>
          )}
          <SceneGuide href={GUIDE.noReadings}>
            {one ? 'Check the Collector' : 'Check the Collectors'}
          </SceneGuide>
        </>
      }
      heading={heading}
      pose="listen"
      title="Waiting for the first Report"
    >
      <p>
        The Hub has paired {pairedNames(empty.names)}. If no readings appear, check that{' '}
        {one ? 'its Collector is' : 'their Collectors are'} running.
      </p>
    </KeeperScene>
  );
}
