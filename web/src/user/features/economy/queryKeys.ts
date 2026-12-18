// The resource editor and the donation pages invalidate the same account's views.
// Keep the prefixes here so neither feature needs to import the other's hooks.
const economy = ['user', 'economy'] as const;
const donations = [...economy, 'donations'] as const;
const endpointChoicesRoot = [...economy, 'endpoint-choices'] as const;
const catalogRoot = [...economy, 'charity-catalog'] as const;
const owner = (accountId: string) => [...donations, accountId] as const;

export const economyKeys = {
  all: economy,
  donationIntake: [...economy, 'donation-intake'] as const,
  donations,
  owner,
  donation: (accountId: string, id: string) => [...owner(accountId), 'detail', id] as const,
  endpointChoicesRoot,
  choices: (accountId: string) => [...endpointChoicesRoot, accountId] as const,
  catalogRoot,
  catalog: (accountId: string) => [...catalogRoot, accountId] as const,
  grants: (accountId: string) => ['user', 'donation-use-grant', accountId] as const,
  useOptions: (accountId: string) => ['user', 'donation-use-options', accountId] as const,
  uses: (accountId: string) => ['user', 'donation-uses', accountId] as const,
  activities: [...economy, 'activities'] as const,
};

export function donationResourceQueries(accountId: string) {
  return [
    economyKeys.owner(accountId),
    economyKeys.catalog(accountId),
    economyKeys.grants(accountId),
    economyKeys.useOptions(accountId),
    economyKeys.uses(accountId),
  ];
}
