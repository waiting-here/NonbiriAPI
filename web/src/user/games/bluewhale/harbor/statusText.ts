/** Keep short clauses together without changing the text copied or announced to the player. */
export function writeHarborHint(target: Element, value: string): void {
  if (target.textContent === value) return;
  const phrases = value.match(/[\s\S]+?(?:[。，！？]| · |$)/gu) ?? [];
  target.replaceChildren(
    ...phrases.map((phrase) => {
      const part = target.ownerDocument.createElement('span');
      part.className = 'hud-phrase';
      part.textContent = phrase;
      return part;
    }),
  );
}
