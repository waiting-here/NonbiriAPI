import { Fragment } from 'react';

// Keep the original message for selection and speech. Only add break
// opportunities at word boundaries, leaving dates, codes and IDs intact.
const words =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null;

export function withWordBreaks(text: string, terms: readonly string[] = []) {
  if (!words || !/\p{Script=Han}/u.test(text)) return text;
  const breaks: number[] = [];
  for (const { index } of words.segment(text)) {
    const pair = text.slice(index - 1, index + 1);
    // WebKit can otherwise keep the next word attached to the punctuation
    // and then break halfway through that word instead.
    // Leave room for the unit and trailing comma after expressions like 7×24.
    const beforeProduct = /^\p{Script=Han}\d$/u.test(pair) && /^\d+×\d/u.test(text.slice(index));
    const beforeNote = /^\p{Script=Han}（$/u.test(pair);
    if (
      !beforeProduct &&
      !beforeNote &&
      !/^[\p{Script=Han}。，；！？、]\p{Script=Han}$/u.test(pair)
    ) {
      continue;
    }
    // Some dictionaries split these terms into single characters.
    if (
      /^(新请求|预留|重试|调用|账务|时区|上游|响应|限流|环节|账号|用户)/u.test(
        text.slice(index - 1, index + 2),
      )
    )
      continue;
    // Keep short, page-specific terms intact even if the dictionary
    // suggests breaks inside them. A break immediately before or after is fine.
    if (
      terms.some((term) => {
        const start = text.lastIndexOf(term, index - 1);
        return start >= 0 && start + term.length > index;
      })
    )
      continue;
    breaks.push(index);
  }
  return [...breaks, text.length].map((end, i) => (
    <Fragment key={end}>
      {i > 0 ? <wbr /> : null}
      {text.slice(breaks[i - 1] ?? 0, end)}
    </Fragment>
  ));
}
