import { createFileRoute, notFound } from '@tanstack/react-router';
import { lazy, Suspense } from 'react';
import type { ReactNode } from 'react';

import type {
  ButtonLooksExample,
  ConfirmationExample,
  ExclusiveChoiceExample,
  ExplainedChoiceExample,
  FilterPatternsExample,
  ListInspectorExample,
  NoticeExample,
  OperatorExample,
  OutcomeLineExample,
  SecretFieldExample,
  SettingFieldExample,
  SettingOutcomeExample,
  ShownOnceExample,
  SourceLabelExample,
  StatusLabelExample,
  TaskDialogExample,
  TextFieldExample,
  TopBarPanelExample,
  ViewLinksExample,
} from '../components/patterns/examples.tsx';
import { contentFrame } from '../lib/layout.ts';
import { titled } from '../lib/page-title.ts';

// The pattern gallery exists only in development. A production build answers
// 404 here and leaves the examples out of its bundle.
const Examples = import.meta.env.DEV
  ? lazy(async () => {
      const examples = await import('../components/patterns/examples.tsx');
      return { default: () => <Gallery {...examples} /> };
    })
  : undefined;

export const Route = createFileRoute('/dev/patterns')({
  beforeLoad: () => {
    if (Examples === undefined) {
      // oxlint-disable-next-line typescript/only-throw-error -- the router's notFound is thrown by design.
      throw notFound();
    }
  },
  component: DevPatterns,
  head: titled('Patterns'),
  validateSearch: ({
    item,
    range,
  }: {
    item?: unknown;
    range?: unknown;
  }): { item?: string; range?: string } => ({
    ...(typeof item === 'string' && { item }),
    ...(typeof range === 'string' && { range }),
  }),
});

function Section({ children, title }: { children: ReactNode; title: string }) {
  return (
    <section className="space-y-3 border-t py-5">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

type Examples = {
  ButtonLooksExample: typeof ButtonLooksExample;
  ConfirmationExample: typeof ConfirmationExample;
  ExclusiveChoiceExample: typeof ExclusiveChoiceExample;
  ExplainedChoiceExample: typeof ExplainedChoiceExample;
  FilterPatternsExample: typeof FilterPatternsExample;
  ListInspectorExample: typeof ListInspectorExample;
  NoticeExample: typeof NoticeExample;
  OperatorExample: typeof OperatorExample;
  OutcomeLineExample: typeof OutcomeLineExample;
  SecretFieldExample: typeof SecretFieldExample;
  SettingFieldExample: typeof SettingFieldExample;
  SettingOutcomeExample: typeof SettingOutcomeExample;
  ShownOnceExample: typeof ShownOnceExample;
  SourceLabelExample: typeof SourceLabelExample;
  StatusLabelExample: typeof StatusLabelExample;
  TaskDialogExample: typeof TaskDialogExample;
  TextFieldExample: typeof TextFieldExample;
  TopBarPanelExample: typeof TopBarPanelExample;
  ViewLinksExample: typeof ViewLinksExample;
};

function Gallery({
  ExclusiveChoiceExample: Choice,
  ExplainedChoiceExample: Explained,
  FilterPatternsExample: Filters,
  StatusLabelExample: Statuses,
  TopBarPanelExample: Panel,
  ViewLinksExample: Views,
  ButtonLooksExample: Looks,
  TextFieldExample: Text,
  ConfirmationExample: Confirm,
  ShownOnceExample: Once,
  OutcomeLineExample: Outcomes,
  OperatorExample: Browser,
  ListInspectorExample: Listed,
  SecretFieldExample: Secrets,
  SettingFieldExample: Fields,
  SettingOutcomeExample: Settled,
  SourceLabelExample: Sources,
  TaskDialogExample: Task,
  NoticeExample: Notices,
}: Examples) {
  const { item, range } = Route.useSearch();
  return (
    <>
      <Section title="Exclusive choice">
        <Choice />
        <Explained />
      </Section>
      <Section title="View links">
        <Views range={range} />
      </Section>
      <Section title="Filter dialog and active filters">
        <Filters />
      </Section>
      <Section title="Status label">
        <Statuses />
      </Section>
      <Section title="Top bar panel">
        <Panel />
      </Section>
      <Section title="Button looks">
        <Looks />
      </Section>
      <Section title="Text field">
        <Text />
      </Section>
      <Section title="A setting’s field">
        <Fields />
        <Secrets />
      </Section>
      <Section title="Origin, lock and draft">
        <Sources />
      </Section>
      <Section title="List with an inspector">
        <Listed item={item} />
      </Section>
      <Section title="What became of a setting">
        <Settled />
      </Section>
      <Section title="Task dialog">
        <Task />
      </Section>
      <Section title="Confirmation">
        <Confirm />
      </Section>
      <Section title="Notice">
        <Notices />
      </Section>
      <Section title="A value shown once">
        <Once />
      </Section>
      <Section title="Outcome line">
        <Outcomes />
      </Section>
      <Section title="This browser">
        <Browser />
      </Section>
    </>
  );
}

function DevPatterns() {
  return (
    <main className={`${contentFrame('narrow')} pb-8`}>
      <h1 className="py-5 text-2xl font-semibold">Patterns</h1>
      {Examples !== undefined && (
        <Suspense>
          <Examples />
        </Suspense>
      )}
    </main>
  );
}
