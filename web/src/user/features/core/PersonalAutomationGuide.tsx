import { DataTable, Fold, type DataColumn } from '@shared/components/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SafeCopyValue } from './components';
import { usePersonalAutomationCopy } from './personalAutomationCopy';
import { personalAutomationExamples as examples } from './personalAutomationExamples';
import './personalAutomationGuide.css';

type RouteRow = readonly [key: (typeof routes)[number][0], path: string];

const routes = [
  ['endpoints', '/api/automation/endpoints'],
  ['endpoint', '/api/automation/endpoints/{id}'],
  ['keys', '/api/automation/endpoints/{id}/keys'],
  ['key', '/api/automation/endpoints/{id}/keys/{keyId}'],
  ['models', '/api/automation/models'],
  ['model', '/api/automation/models/{id}'],
  ['bindings', '/api/automation/models/{id}/bindings'],
] as const;

export function PersonalAutomationGuide() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <div className="personal-automation-guide">
      <Fold title={t('user.core.keys.automationTitle')} open={open} onOpenChange={setOpen}>
        {open ? <AutomationInstructions /> : null}
      </Fold>
    </div>
  );
}

function AutomationInstructions() {
  const { t: text } = usePersonalAutomationCopy();
  const routeColumns: DataColumn<RouteRow>[] = [
    {
      key: 'method',
      header: text('method'),
      cell: 'meta',
      render: () => 'GET',
    },
    {
      key: 'path',
      header: text('path'),
      cell: 'title',
      render: ([, path]) => <code>{path}</code>,
    },
    {
      key: 'purpose',
      header: text('purpose'),
      cell: 'meta',
      render: ([key]) => text(key),
    },
  ];
  const example = (key: keyof typeof examples) => (
    <div>
      <h4>{text(key === 'read' ? 'readExample' : key)}</h4>
      <SafeCopyValue value={examples[key]} label={text(key === 'read' ? 'readExample' : key)} />
    </div>
  );
  return (
    <div className="core-stack">
      <p>{text('intro')}</p>
      <section>
        <h3>{text('identityTitle')}</h3>
        <p>{text('identity')}</p>
        <p>{text('scope')}</p>
      </section>
      <section>
        <h3>{text('lookupTitle')}</h3>
        <p>{text('lookup')}</p>
        <DataTable
          caption={text('lookupTitle')}
          columns={routeColumns}
          rows={routes}
          rowKey={([key]) => key}
        />
        <p>{text('pagination')}</p>
        {example('read')}
      </section>
      <section>
        <h3>{text('importTitle')}</h3>
        <p>{text('import')}</p>
        {example('importBody')}
        {example('importRequest')}
      </section>
      <section>
        <h3>{text('bindTitle')}</h3>
        <p>{text('bind')}</p>
        <p>{text('catalog')}</p>
        {example('bindBody')}
        {example('bindRequest')}
      </section>
      <section>
        <h3>{text('resultTitle')}</h3>
        <p>{text('result')}</p>
        {example('resultExample')}
        <p>{text('retry')}</p>
        <p>{text('statuses')}</p>
        <p>{text('limits')}</p>
      </section>
    </div>
  );
}
