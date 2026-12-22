import { useRegisteredCopy } from '@shared/i18n/useRegisteredCopy';

const keys = {
  description: 'user.models.description',
  callName: 'user.models.callName',
  createHelp: 'user.models.createHelp',
  open: 'user.models.open',
  settingsSummary: 'user.models.settingsSummary',
  prefixHelp: 'user.models.prefixHelp',
  clientValue: 'user.models.clientValue',
  sources: 'user.models.sources',
  status: 'user.models.status',
  actions: 'user.models.actions',
  balancedSummary: 'user.models.balancedSummary',
  balancedHelp: 'user.models.balancedHelp',
  sourceCount: 'user.models.sourceCount',
  sourceTotal: 'user.models.sourceTotal',
  orderedSummary: 'user.models.orderedSummary',
  randomSummary: 'user.models.randomSummary',
  retrySummary: 'user.models.retrySummary',
  emptyBody: 'user.models.emptyBody',
  addService: 'user.models.addService',
  advanced: 'user.models.advanced',
  advancedHelp: 'user.models.advancedHelp',
  responsesHelp: 'user.models.responsesHelp',
  generalHelp: 'user.models.generalHelp',
  default: 'user.models.default',
  customized: 'user.models.customized',
  retryHelp: 'user.models.retryHelp',
  toolsHelp: 'user.models.toolsHelp',
  sourceSearch: 'user.models.sourceSearch',
  sourcePlaceholder: 'user.models.sourcePlaceholder',
  sourceSearchHelp: 'user.models.sourceSearchHelp',
  filterService: 'user.models.filterService',
  allServices: 'user.models.allServices',
  searchCount: 'user.models.searchCount',
  manual: 'user.models.manual',
  manualHelp: 'user.models.manualHelp',
  manualSaved: 'user.models.manualSaved',
  service: 'user.models.service',
  key: 'user.models.key',
  modelName: 'user.models.modelName',
  moreSource: 'user.models.moreSource',
  orderChanged: 'user.models.orderChanged',
  dirtyCount: 'user.models.dirtyCount',
  discard: 'user.models.discard',
  deleteHelp: 'user.models.deleteHelp',
} as const;

export function advancedHelpKey(types: readonly string[]) {
  if (types.includes('chat_completions')) return 'advancedHelp';
  return types.includes('responses') ? 'responsesHelp' : 'generalHelp';
}

export function useModelText() {
  return useRegisteredCopy(keys).t;
}
