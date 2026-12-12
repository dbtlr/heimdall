import { expect, test } from 'bun:test';

import type { ApplicationRecord, ServiceRecord, UpdateManager } from '@heimdall/schema';

import { deriveServiceVersion, parseDockerImage } from './service-versions.ts';
import { NOW } from './testing/hub.ts';

const APPLICATION: ApplicationRecord = {
  name: 'nginx',
  source: 'github:nginx/nginx',
  version: '1.26',
};
const SERVICE: ServiceRecord = { application: 'nginx', name: 'web', supervisor: 'none' };
const DOCKER: ServiceRecord = { container: 'web', name: 'web', supervisor: 'docker' };
const CENSUS = {
  observation: {
    installation: '/',
    installed: {
      names: ['nginx:arm64', 'nginx:amd64'],
      observedAt: NOW,
      versions: [
        { name: 'nginx:arm64', version: '1.28' },
        { name: 'nginx:amd64', version: '1.29' },
      ],
    },
    manager: 'apt',
    observedAt: NOW,
    result: { kind: 'unavailable', reason: 'Metadata unavailable.' },
  } satisfies UpdateManager,
  withdrawn: false,
};

test('parseDockerImage normalizes official, registry, port, tag, and digest references', () => {
  const cases: [string, string | null, string | null][] = [
    ['nginx', null, 'oci:docker.io/library/nginx'],
    ['nginx:1.27', '1.27', 'oci:docker.io/library/nginx'],
    ['docker.io/library/nginx:1.27', '1.27', 'oci:docker.io/library/nginx'],
    ['index.docker.io/nginx:1.27', '1.27', 'oci:docker.io/library/nginx'],
    ['team/app:2', '2', 'oci:docker.io/team/app'],
    ['ghcr.io/team/app:2', '2', 'oci:ghcr.io/team/app'],
    ['localhost/app', null, 'oci:localhost/app'],
    ['localhost:5000/app:1', '1', 'oci:localhost:5000/app'],
    ['localhost:5000/app', null, 'oci:localhost:5000/app'],
    ['registry:5000/app:1', '1', 'oci:registry:5000/app'],
    ['nginx@sha256:abc', null, 'oci:docker.io/library/nginx'],
    ['nginx:1.27@sha256:abc', '1.27', 'oci:docker.io/library/nginx'],
  ];
  for (const [image, version, upstream] of cases) {
    expect(parseDockerImage(image)).toEqual({ upstream, version });
  }
});

test('parseDockerImage returns null for bare digests and hex image IDs', () => {
  for (const image of ['sha256:abc', 'a'.repeat(64), '4f2a1b3c9d8e']) {
    expect(parseDockerImage(image)).toEqual({ upstream: null, version: null });
  }
});

test('Docker Service derives tag from image and upstream from Application when named, else normalized image', () => {
  expect(
    deriveServiceVersion({ applications: [], image: 'nginx:1.27', now: NOW, service: DOCKER }),
  ).toEqual({ censusLapsed: false, upstream: 'oci:docker.io/library/nginx', version: '1.27' });

  expect(
    deriveServiceVersion({
      applications: [APPLICATION],
      image: 'nginx:1.27',
      now: NOW,
      service: { ...DOCKER, application: 'nginx' },
    }),
  ).toEqual({ censusLapsed: false, upstream: 'github:nginx/nginx', version: '1.27' });
});

test('Docker Service never falls back to recorded version or image upstream when Application is missing or lacks upstream', () => {
  expect(
    deriveServiceVersion({
      applications: [],
      image: 'nginx:1.27',
      now: NOW,
      service: { ...DOCKER, application: 'missing' },
    }),
  ).toEqual({ censusLapsed: false, upstream: null, version: '1.27' });

  expect(
    deriveServiceVersion({
      applications: [APPLICATION],
      now: NOW,
      service: { ...DOCKER, application: 'nginx' },
    }),
  ).toEqual({ censusLapsed: false, upstream: 'github:nginx/nginx', version: null });

  expect(
    deriveServiceVersion({
      applications: [{ name: 'nginx', version: '1.26' }],
      image: 'nginx:1.27',
      now: NOW,
      service: { ...DOCKER, application: 'nginx' },
    }),
  ).toEqual({ censusLapsed: false, upstream: null, version: '1.27' });
});

test('non-Docker Service takes Application version and verbatim upstream, ignoring Docker image', () => {
  for (const upstream of ['custom:anything', undefined]) {
    expect(
      deriveServiceVersion({
        applications: [{ ...APPLICATION, source: upstream }],
        image: 'ignored:9',
        now: NOW,
        service: SERVICE,
      }),
    ).toEqual({ censusLapsed: false, upstream: upstream ?? null, version: '1.26' });
  }
});

test('Service without a recorded Application has unknown version and upstream', () => {
  for (const service of [SERVICE, { name: 'web', supervisor: 'none' } satisfies ServiceRecord]) {
    expect(deriveServiceVersion({ applications: [], now: NOW, service })).toEqual({
      censusLapsed: false,
      upstream: null,
      version: null,
    });
  }
});

test('APT matches any architecture and takes the first confirmed version in census order', () => {
  expect(
    deriveServiceVersion({
      applications: [{ ...APPLICATION, source: 'apt:nginx' }],
      censuses: [CENSUS],
      now: NOW,
      service: SERVICE,
    }),
  ).toEqual({ censusLapsed: false, upstream: 'apt:nginx', version: '1.28' });
});

test('census freshness uses the installed observation time, including the 24-hour boundary', () => {
  expect(
    deriveServiceVersion({
      applications: [{ ...APPLICATION, source: 'apt:nginx' }],
      censuses: [
        {
          ...CENSUS,
          observation: {
            ...CENSUS.observation,
            installed: { ...CENSUS.observation.installed, observedAt: NOW - 86_400_000 },
            observedAt: NOW - 2 * 86_400_000,
          },
        },
      ],
      now: NOW,
      service: SERVICE,
    }),
  ).toEqual({ censusLapsed: false, upstream: 'apt:nginx', version: '1.28' });
});

test('Homebrew matches formula and cask from any installation and takes the first matching census', () => {
  for (const name of ['formula:nginx', 'cask:nginx']) {
    const observation: UpdateManager = {
      ...CENSUS.observation,
      installation: '/opt/other-brew',
      installed: { names: [name], observedAt: NOW, versions: [{ name, version: '1.30' }] },
      manager: 'homebrew',
    };
    expect(
      deriveServiceVersion({
        applications: [{ ...APPLICATION, source: 'brew:nginx' }],
        censuses: [
          CENSUS,
          { observation, withdrawn: false },
          {
            observation: {
              ...observation,
              installation: '/opt/another-brew',
              installed: { names: [name], observedAt: NOW, versions: [{ name, version: '1.31' }] },
            },
            withdrawn: false,
          },
        ],
        now: NOW,
        service: SERVICE,
      }),
    ).toEqual({ censusLapsed: false, upstream: 'brew:nginx', version: '1.30' });
  }
});

test('a package census never replaces a Docker image tag', () => {
  expect(
    deriveServiceVersion({
      applications: [{ ...APPLICATION, source: 'apt:nginx' }],
      censuses: [CENSUS],
      image: 'nginx:1.27',
      now: NOW,
      service: { ...DOCKER, application: 'nginx' },
    }),
  ).toEqual({ censusLapsed: false, upstream: 'apt:nginx', version: '1.27' });
});

test('withdrawn, stale, future-dated, and missing-installed censuses lapse and keep recorded version', () => {
  const lapsed: { observation: UpdateManager; withdrawn: boolean }[] = [
    { ...CENSUS, withdrawn: true },
    {
      ...CENSUS,
      observation: {
        ...CENSUS.observation,
        installed: { ...CENSUS.observation.installed, observedAt: NOW - 86_400_001 },
      },
    },
    {
      ...CENSUS,
      observation: {
        ...CENSUS.observation,
        installed: { ...CENSUS.observation.installed, observedAt: NOW + 86_400_000 },
      },
    },
    { ...CENSUS, observation: { ...CENSUS.observation, installed: undefined } },
  ];

  for (const census of lapsed) {
    expect(
      deriveServiceVersion({
        applications: [{ ...APPLICATION, source: 'apt:nginx' }],
        censuses: [census],
        now: NOW,
        service: SERVICE,
      }),
    ).toEqual({ censusLapsed: true, upstream: 'apt:nginx', version: '1.26' });
  }
});

test('fresh censuses lacking package versions or matching another package do not lapse and keep recorded version', () => {
  const fresh: { observation: UpdateManager; withdrawn: boolean }[] = [
    {
      ...CENSUS,
      observation: {
        ...CENSUS.observation,
        installed: { names: ['nginx:amd64'], observedAt: NOW },
      },
    },
    {
      ...CENSUS,
      observation: {
        ...CENSUS.observation,
        installed: {
          names: ['nginx-extra:amd64'],
          observedAt: NOW,
          versions: [{ name: 'nginx-extra:amd64', version: '9' }],
        },
      },
    },
  ];

  for (const census of fresh) {
    expect(
      deriveServiceVersion({
        applications: [{ ...APPLICATION, source: 'apt:nginx' }],
        censuses: [census],
        now: NOW,
        service: SERVICE,
      }),
    ).toEqual({ censusLapsed: false, upstream: 'apt:nginx', version: '1.26' });
  }
});
