import { expect, type Locator, type Page } from '@playwright/test';

/** Exercise text and page zoom without losing the current form or selection. */
export async function withEnlargedView(
  page: Page,
  width: number,
  mode: 'text' | 'page' | 'both',
  check: () => Promise<void>,
) {
  const viewport = page.viewportSize()!;
  const previous = await page.evaluate(() => {
    const style = document.documentElement.style;
    return { fontSize: style.fontSize, zoom: style.zoom };
  });
  try {
    await page.setViewportSize({ width, height: 840 });
    await page.evaluate(async (mode) => {
      const style = document.documentElement.style;
      style.fontSize = mode === 'page' ? '16px' : '32px';
      style.zoom = mode === 'text' ? '1' : '2';
      await document.fonts.ready;
    }, mode);
    await check();
  } finally {
    await page.evaluate((values) => {
      Object.assign(document.documentElement.style, values);
    }, previous);
    await page.setViewportSize(viewport);
  }
}

/** Detect mid-word breaks, including words in children of tabs and buttons. */
export async function expectWholeWords(controls: Locator, wordPattern = '[A-Za-z]{3,}') {
  await expect(controls.last()).toBeVisible();
  await controls.page().evaluate(() => document.fonts.ready);
  const broken = await controls.evaluateAll(
    (labels, pattern) =>
      labels.flatMap((label) => {
        const fragments: string[] = [];
        const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT);
        // A word can cross several text nodes and optional <wbr> breaks.
        // Keep independent children (for example a badge and a title) separate.
        const runs: Node[][] = [];
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          const prev = text.previousSibling;
          const before = prev?.nodeName === 'WBR' ? prev.previousSibling : prev;
          const last = runs.at(-1);
          if (last && last.at(-1) === before) last.push(text);
          else runs.push([text]);
        }
        const range = document.createRange();
        for (const run of runs) {
          let value = '';
          const parts = run.map((node) => {
            const start = value.length;
            value += node.textContent ?? '';
            return { node, start, end: value.length };
          });
          for (const match of value.matchAll(new RegExp(pattern, 'gu'))) {
            if (!match[0]) continue;
            const end = match.index + match[0].length;
            const first = parts.find((part) => part.end > match.index)!;
            const last = parts.find((part) => part.end >= end)!;
            range.setStart(first.node, match.index - first.start);
            range.setEnd(last.node, end - last.start);
            const lines = new Set(
              Array.from(range.getClientRects())
                .filter((rect) => rect.width > 0)
                .map((rect) => Math.round(rect.top)),
            );
            if (lines.size > 1) fragments.push(match[0]);
          }
        }
        return fragments;
      }),
    wordPattern,
  );
  expect(broken).toEqual([]);
}

/** Check the rendered label and its containing column, including side panes. */
export async function expectSingleLineActions(actions: Locator, count = 1) {
  await expect(actions).toHaveCount(count);
  await actions.page().evaluate(() => document.fonts.ready);
  await expect
    .poll(() =>
      actions.evaluateAll((buttons) =>
        buttons.map((button) => {
          const label = document.createRange();
          const lines = new Set<number>();
          const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
          for (let text = walker.nextNode(); text; text = walker.nextNode()) {
            if (!text.textContent?.trim()) continue;
            label.selectNodeContents(text);
            for (const rect of label.getClientRects()) lines.add(Math.round(rect.top));
          }
          const frame = button.closest('.nb-table-wrap') ?? button.parentElement!;
          const bounds = frame.getBoundingClientRect();
          const box = button.getBoundingClientRect();
          return {
            lines: lines.size,
            clipped:
              button.scrollWidth > button.clientWidth + 1 ||
              frame.scrollWidth > frame.clientWidth + 1,
            outside:
              box.left < Math.max(0, bounds.left) - 1 ||
              box.right > Math.min(document.documentElement.clientWidth, bounds.right) + 1,
          };
        }),
      ),
    )
    .toEqual(Array(count).fill({ lines: 1, clipped: false, outside: false }));
}

/** Check both ends of the control even when an ancestor clips horizontal overflow. */
export async function expectControlsInFrame(controls: Locator, frame: string) {
  await expect(controls.first()).toBeVisible();
  await controls.page().evaluate(() => document.fonts.ready);
  const overflow = await controls.evaluateAll(
    (nodes, selector) =>
      nodes
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          const box = el.closest(selector)?.getBoundingClientRect();
          return (
            !box ||
            rect.left < Math.max(0, box.left) - 1 ||
            rect.right > Math.min(document.documentElement.clientWidth, box.right) + 1 ||
            el.scrollWidth > el.clientWidth + 1
          );
        })
        .map((el) => el.textContent),
    frame,
  );
  expect(overflow).toEqual([]);
}

/** Check the editable space after subtracting padding, including the unit and the panel edge. */
export async function expectReadableNumbers(inputs: Locator, container: string) {
  await expect(inputs.first()).toBeVisible();
  await inputs.page().evaluate(() => document.fonts.ready);
  await expect
    .poll(() =>
      inputs.evaluateAll((nodes, selector) => {
        const canvas = document.createElement('canvas').getContext('2d')!;
        const errors: string[] = [];
        for (const field of nodes) {
          const el = field as HTMLInputElement;
          const bounds = el.closest(selector)?.getBoundingClientRect();
          const affix = el.closest('.nb-affix');
          const box = (affix ?? el).getBoundingClientRect();
          const style = getComputedStyle(el);
          // Some text editors already exclude padding from clientWidth. Only
          // subtract padding and borders from the outer, unscaled width.
          const room = Math.min(
            el.clientWidth,
            el.offsetWidth -
              parseFloat(style.borderLeftWidth) -
              parseFloat(style.borderRightWidth) -
              parseFloat(style.paddingLeft) -
              parseFloat(style.paddingRight),
          );
          const unit = affix?.querySelector('.nb-affix__unit')?.getBoundingClientRect();
          canvas.font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(
            ' ',
          );
          if (
            !bounds ||
            box.left < Math.max(0, bounds.left) - 1 ||
            box.right > Math.min(innerWidth, bounds.right) + 1 ||
            box.height < 1 ||
            room < canvas.measureText('000').width - 1 ||
            el.scrollWidth > el.clientWidth + 1 ||
            (unit &&
              (unit.width < 1 ||
                unit.left < box.left - 1 ||
                unit.right > box.right + 1 ||
                unit.bottom > box.bottom + 1))
          ) {
            errors.push(el.name || el.labels?.[0]?.textContent || el.type);
          }
        }
        return errors;
      }, container),
    )
    .toEqual([]);
}

export async function setControlChecked(control: Locator, checked: boolean) {
  if ((await control.isChecked()) !== checked) {
    await expect(control).toBeEnabled();
    await control.focus();
    await control.press('Space');
  }
  await expect(control).toBeChecked({ checked });
}

/** Resolve the exact visible label, then click the native disclosure that owns it. */
export async function clickDisclosure(label: Locator) {
  await expect(label).toBeVisible();
  await label.locator('xpath=ancestor-or-self::summary[1]').click();
}

async function settleControl(control: Locator) {
  await control.evaluate(async (el) => {
    await Promise.allSettled(
      el
        .getAnimations()
        .filter((a) => a instanceof CSSTransition)
        .map((a) => a.finished),
    );
  });
}

// A stationary pointer must stay on the original target through hover and press.
export async function clickControlEdge(control: Locator, edge: 'top' | 'bottom') {
  const page = control.page();
  await page.mouse.move(0, 0);
  await control.evaluate((el) =>
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }),
  );
  await expect(control).toBeInViewport({ ratio: 1 });
  await settleControl(control);
  const point = await control.evaluate((el, edge) => {
    const box = el.getBoundingClientRect();
    const x = Math.floor(box.left + box.width / 2);
    // The visible edge of a tilted card can be inside its bounding box.
    for (let inset = 0; inset < box.height / 10; inset++) {
      const y = edge === 'top' ? Math.ceil(box.top) + inset : Math.ceil(box.bottom) - 1 - inset;
      if (el.contains(document.elementFromPoint(x, y))) return { x, y };
    }
    throw new Error('The ' + edge + ' edge is not visible');
  }, edge);
  const check = async () => {
    await settleControl(control);
    expect(
      await control.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point),
    ).toBe(true);
  };
  await control.hover();
  await check();
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  try {
    await check();
  } finally {
    await page.mouse.up();
  }
}

export async function expectStableDisclosure(summary: Locator) {
  const body = summary.locator('..').locator(':scope > .nb-fold__body');
  await expect(summary).toBeVisible();
  await expect(body).toBeHidden();
  await summary.page().evaluate(() => document.fonts.ready);
  await summary.scrollIntoViewIfNeeded();
  const rect = await summary.boundingBox();
  if (!rect) throw new Error('Missing disclosure control');
  const click = () => summary.page().mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await click();
  await expect(body).toBeVisible();
  await expect(summary).toBeFocused();
  expect(await summary.boundingBox()).toEqual(rect);
  await click();
  await expect(body).toBeHidden();
  await expect(summary).toBeFocused();
  await summary.press('Enter');
  await expect(body).toBeVisible();
  await summary.press('Space');
  await expect(body).toBeHidden();
  await expect(summary).toBeFocused();
}

export async function submitPendingReview(
  page: Page,
  label: string,
  trigger = page.getByRole('button', { name: label, exact: true }),
) {
  await trigger.click();
  const confirmation = page.getByRole('alertdialog', { name: label, exact: true });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole('button', { name: label, exact: true }).click();
}
