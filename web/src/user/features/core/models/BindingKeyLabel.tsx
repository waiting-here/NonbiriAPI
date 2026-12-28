interface KeyLabel {
  id: string;
  note?: string;
  head?: string;
  tail?: string;
}

// Notes and masked fragments may coincide for two keys on the same endpoint.
// Use the same endpoint key number in the picker, draft and saved route.
export function BindingKeyLabel({ id, note, head, tail }: KeyLabel) {
  return (
    <>
      {note ? (
        <>
          <bdi>{note}</bdi> ·{' '}
        </>
      ) : null}
      {head || tail ? (
        <>
          <bdi dir="ltr" className="core-mono">
            {head}…{tail}
          </bdi>{' '}
        </>
      ) : null}
      <bdi dir="ltr">#{id}</bdi>
    </>
  );
}
