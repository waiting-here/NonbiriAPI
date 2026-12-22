// Public names only. Nested fields and manual exclusions are separate.
export const OPTIONAL_SAMPLING_PARAMETERS = [
  'presence_penalty',
  'frequency_penalty',
  'temperature',
  'top_p',
  'top_k',
  'seed',
] as const;
export type OptionalSamplingParameter = (typeof OPTIONAL_SAMPLING_PARAMETERS)[number];
