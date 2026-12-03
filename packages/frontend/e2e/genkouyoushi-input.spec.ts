import { test, expect, type Page } from '@playwright/test';

/**
 * Genkouyoushi（Mint メッセージ入力）の実ブラウザ回帰テスト。
 *
 * jsdom では React の onBeforeInput（native beforeinput ではなく textInput/keypress 合成）の
 * 実挙動 — 「preventDefault すると input が来ない」「削除は届かない」「inputType は無い」 —
 * を再現できない。ここでは実 Chromium で、過去に本文へ改行が混入した／state が DOM と
 * ずれた操作列をそのまま打ち、確定本文（onChange の値）と textarea の値・caret を検証する。
 * IME は CDP（Input.imeSetComposition → Input.insertText）で注入する。
 *
 * Mobile Chrome プロジェクト（Pixel 5 = Android UA）でも走らせる: Android 分岐
 * （W5 が先取りせず input で DOM 差分同期）を実 UA で踏む。
 */
test.skip(({ browserName }) => browserName !== 'chromium', 'CDP の IME 注入は Chromium 専用');

const HARNESS = '/dev/genkouyoushi';

const textarea = (page: Page) => page.locator('.genkouyoushi__textarea');

/** 親 state（= 送信される本文） */
const manual = async (page: Page): Promise<string> =>
  JSON.parse((await page.getByTestId('manual').textContent()) ?? '""') as string;

const changes = async (page: Page): Promise<string[]> =>
  JSON.parse((await page.getByTestId('changes').textContent()) ?? '[]') as string[];

const domState = (page: Page) =>
  textarea(page).evaluate((el: HTMLTextAreaElement) => ({
    value: el.value,
    sel: el.selectionStart,
  }));

const setCaret = (page: Page, pos: number) =>
  textarea(page).evaluate((el: HTMLTextAreaElement, p) => el.setSelectionRange(p, p), pos);

/** IME 確定: 変換中テキストを置いてから確定（Chromium の compositionstart〜end を踏む） */
async function imeCommit(page: Page, text: string) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
  await cdp.send('Input.insertText', { text });
  await cdp.detach();
}

/**
 * SSR の textarea は hydration 前から存在するため、ハーネスの useEffect が window に
 * トレース API を置くまで待つ。待たずに打鍵すると React 不在のまま DOM だけが進み、
 * hydration 後の W1 シード（state → DOM）で消える（Firefox で再現した harness 側の競合）
 */
const waitForHydration = (page: Page) =>
  page.waitForFunction(
    () =>
      typeof (window as Window & { __genkouyoushiTrace?: unknown }).__genkouyoushiTrace ===
      'function',
  );

test.beforeEach(async ({ page }) => {
  await page.goto(HARNESS);
  await waitForHydration(page);
  await textarea(page).focus();
});

test('途中で Backspace した直後に打った文字で本文に改行が混入しない', async ({ page }) => {
  await page.keyboard.type('abcdefghijkl');
  expect(await domState(page)).toEqual({ value: 'abcdefghi\njkl', sel: 13 });

  await setCaret(page, 2);
  await page.keyboard.press('Backspace');
  expect(await manual(page)).toBe('acdefghijkl');

  await page.keyboard.type('x');
  expect(await manual(page)).toBe('axcdefghijkl');
  expect(await domState(page)).toEqual({ value: 'axcdefghi\njkl', sel: 2 });
  for (const c of await changes(page)) expect(c).not.toContain('\n');
});

test('文字入力直後の space とカットが本文に反映される（DOM と state がずれない）', async ({
  page,
}) => {
  await page.keyboard.type('abc');
  await page.keyboard.press('Space');
  expect(await manual(page)).toBe('abc ');

  await textarea(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 2));
  await page.keyboard.press('ControlOrMeta+x');
  expect(await manual(page)).toBe('c ');
  expect((await domState(page)).value).toBe('c ');
});

test('IME で文中に確定しても改行が混入せず、caret が確定位置に残る', async ({ page }) => {
  await imeCommit(page, 'あいうえおかきくけこさし');
  expect(await manual(page)).toBe('あいうえおかきくけこさし');
  expect((await domState(page)).value).toBe('あいうえおかきくけ\nこさし');

  await setCaret(page, 2);
  await imeCommit(page, 'ん');
  expect(await manual(page)).toBe('あいんうえおかきくけこさし');
  expect(await domState(page)).toEqual({ value: 'あいんうえおかきく\nけこさし', sel: 3 });
});

test('行頭（自動改行の直後）の Backspace が 1 回で前行末尾のセルを消す', async ({ page }) => {
  await page.keyboard.type('123456789A');
  expect((await domState(page)).value).toBe('123456789\nA');

  await setCaret(page, 10); // 2 行目先頭（'\n' の後）
  await page.keyboard.press('Backspace');
  expect(await manual(page)).toBe('12345678A');
  expect(await domState(page)).toEqual({ value: '12345678A', sel: 8 });
});

test('自動改行だけを選択して Backspace しても隣接セルは消えない', async ({ page }) => {
  await page.keyboard.type('123456789A');
  await textarea(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(9, 10));
  await page.keyboard.press('Backspace');
  expect(await manual(page)).toBe('123456789A');
  expect((await domState(page)).value).toBe('123456789\nA');
});

test('手動改行の直前にある自動改行だけを選択して Backspace しても手動改行は残る', async ({
  page,
}) => {
  await page.keyboard.type('123456789');
  await page.keyboard.press('Enter');
  await page.keyboard.type('A');
  expect(await manual(page)).toBe('123456789\nA');
  expect((await domState(page)).value).toBe('123456789\n\nA'); // 9 = 自動, 10 = 手動

  await textarea(page).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(9, 10));
  await page.keyboard.press('Backspace');
  expect(await manual(page)).toBe('123456789\nA');
  expect((await domState(page)).value).toBe('123456789\n\nA');
});

test('コピーは自動改行を除いた本文を clipboard に書く', async ({ page }) => {
  await page.keyboard.type('123456789A');
  // React のハンドラ（root）より後に走る document の bubble リスナーで payload を読む
  await page.evaluate(() => {
    document.addEventListener('copy', (e) => {
      (window as Window & { __copied?: string }).__copied = (
        e as ClipboardEvent
      ).clipboardData?.getData('text/plain');
    });
  });
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  expect(await page.evaluate(() => (window as Window & { __copied?: string }).__copied)).toBe(
    '123456789A',
  );
});

test('prefilled value（エラー後の再表示）が textarea にシードされ、続けて打っても本文が消えない', async ({
  page,
}) => {
  await page.goto(`${HARNESS}?value=${encodeURIComponent('あいう')}`);
  await waitForHydration(page);
  expect((await domState(page)).value).toBe('あいう');

  await textarea(page).focus();
  await setCaret(page, 3);
  await page.keyboard.type('x');
  expect(await manual(page)).toBe('あいうx');
});
