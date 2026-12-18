/** Let the browser wrap a call name without putting spaces or invisible
 * characters into the name a reader selects or copies. */
export function ModelCallName({ value }: { value: string }) {
  const divider = value.indexOf('/') + 1;
  if (!divider) return value;
  const prefix = value.startsWith('[公益]') ? '[公益]' : '';
  return (
    <>
      {prefix && (
        <>
          {prefix}
          <wbr />
        </>
      )}
      {value.slice(prefix.length, divider)}
      <wbr />
      {value.slice(divider)}
    </>
  );
}
