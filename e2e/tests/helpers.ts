import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

const WCAG_21_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** No WCAG 2.1 A or AA problem that axe can find. There is no list of exceptions. */
export async function checkA11y(page: Page, view: string): Promise<void> {
  // Text that is still fading in has too little contrast.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState === 'finished' ||
          animation.effect?.getComputedTiming().iterations === Infinity,
      ),
  );
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
  const found = violations.map(({ id, help, nodes }) => ({
    ...{ id, help },
    where: nodes.map(({ html, failureSummary }) => `${html}\n${failureSummary}`),
  }));
  // Soft: one run reports the problems of all views.
  expect.soft(found, `accessibility of ${view}`).toEqual([]);
}

type NewQuestion = {
  type: 'Single answer' | 'Multiple answers' | 'True or false';
  text: string;
  /** Empty for true or false. */
  options: string[];
  right: string[];
};

/** Fills in one question in the editor. */
export async function addQuestion(page: Page, question: NewQuestion): Promise<void> {
  const { type, text, options, right } = question;
  await page.getByRole('button', { name: type, exact: true }).click();
  await page.getByLabel('Question', { exact: true }).fill(text);
  for (const [index, option] of options.entries()) {
    await page.getByLabel(`Option ${index + 1}`, { exact: true }).fill(option);
  }
  for (const option of right) {
    const index = options.indexOf(option);
    const name = index < 0 ? option : `Option ${index + 1}`;
    await page.getByLabel(`${name} is correct`).check();
  }
  // Long enough for a slow computer: a question ends as soon as everyone has answered.
  await page.getByLabel('Time limit').selectOption('120');
}

/** The score in the header of a phone. */
export async function scoreOf(phone: Page): Promise<number> {
  const text = await phone.getByLabel('Your score').textContent();
  return Number(text?.replace(/\D/g, ''));
}
