/** External account identifiers use uint64. Local users have positive int64 IDs. */
export function validDiscordID(value: string): boolean {
  return /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= 18_446_744_073_709_551_615n;
}

export function validResourceID(value: string): boolean {
  return /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9_223_372_036_854_775_807n;
}

export const validUserID = validResourceID;
