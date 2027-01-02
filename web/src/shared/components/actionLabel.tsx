import { Fragment, type ReactNode } from 'react';

// Give long labels such as account deletion word boundaries without changing
// their accessible name. A short action or a caller with its own markup is intact.
export function actionLabel(label: ReactNode) {
  if (
    typeof label !== 'string' ||
    label.length < 5 ||
    !/^\p{Script=Han}+(?:[，、]\p{Script=Han}+)*$/u.test(label) ||
    typeof Intl.Segmenter !== 'function'
  )
    return label;
  const words = new Intl.Segmenter('zh', { granularity: 'word' }).segment(label);
  // Some browser dictionaries split these common terms into individual characters.
  const canBreak = (index: number) =>
    index > 0 &&
    label[index] !== '，' &&
    label[index] !== '、' &&
    !/^(密钥|手动|整把|端点|绑定|账号|额度|加载|页面)$/u.test(label.slice(index - 1, index + 1)) &&
    !(
      label[index] === '名' &&
      label[index + 1] !== '称' &&
      /^(调用|模型)$/u.test(label.slice(index - 2, index))
    );
  return (
    <span>
      {Array.from(words, ({ segment, index }) => (
        <Fragment key={index}>
          {canBreak(index) ? <wbr /> : null}
          {segment}
        </Fragment>
      ))}
    </span>
  );
}
