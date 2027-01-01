// Chinese card names have no spaces around the separator. Keep the original
// text for copying and speech, and let longer titles wrap within either part.
export function CardName({ name }: { name: string }) {
  const parts = /^(\p{Script=Han}+·)(\S+)$/u.exec(name);
  if (!parts) return name;
  return (
    <span className="gacha-card-name">
      {parts[1]}
      <wbr />
      {parts[2]}
    </span>
  );
}
