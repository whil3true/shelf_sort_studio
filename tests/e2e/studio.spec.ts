import { existsSync } from 'node:fs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { expect, test, type Page } from '@playwright/test';
import type Phaser from 'phaser';
import type { AudioEffect } from '../../src/audio/AudioAssetManifest.ts';
import { EndlessSession } from '../../src/game/EndlessSession.ts';
import {
  clearForRestock, lossPath, lossSeed, moveSupplyPath, moveSupplySeed, restockSave, supplyPath, supplySeed,
} from '../support/endless-fixtures.ts';
import { LEVELS } from '../../src/game/Levels.ts';
import type { Move, Slot } from '../../src/game/Board.ts';
import type { AdCallbacks } from '../../src/platform/Platform.ts';
import { ART_REFRESH } from '../../src/ui/ArtAssets.ts';
import { word } from '../../src/ui/Locale.ts';
import {
  campaignLayout, columns, compositionLeft, compositionRight, gameBoardTop, gameControlsY, gameHeaderY,
  navigation, shelfCenter, studioHeight,
} from '../../src/ui/StudioLayout.ts';
import type { StudioHost } from '../../src/ui/StudioScene.ts';
import audioAssets from '../../src/audio/AudioAssets.json' with { type: 'json' };

const saveKey = 'shelf-sort-studio';
type Snapshot = { locale: string; cleared: number[]; volumes: { music: number; effects: number };
  active: { level: number; moves: Move[] } | null; endless?: ReturnType<EndlessSession['snapshot']> | null;
  endlessRecord?: number } | null;
type MockSdk = { calls: string[]; events: Record<string, () => void>;
  interstitial: AdCallbacks[]; rewarded: AdCallbacks[]; shift: number };

function canvas(page: Page, screen: string) { return page.locator(`canvas[aria-label="${screen}"]`); }
async function point(page: Page, x: number, y: number) {
  return page.locator('canvas[aria-label]').evaluate((canvas, { x, y }) => {
    const box = canvas.getBoundingClientRect();
    const style = getComputedStyle(document.body);
    const inset = (edge: string) => parseFloat(style.getPropertyValue(`--safe-${edge}`)) || 0;
    const left = inset('left'), right = inset('right'), top = inset('top'), bottom = inset('bottom');
    const width = box.width - left - right, height = box.height - top - bottom;
    const fit = Math.min(width / 480, height / 800);
    return {
      x: box.x + left + width / 2 + (x - 240) * fit,
      y: box.y + top + height / 2 + (y - 400) * fit,
    };
  }, { x, y });
}
async function click(page: Page, x: number, y: number) {
  const at = await point(page, x, y);
  await page.mouse.click(at.x, at.y);
}
async function tap(page: Page, x: number, y: number) {
  const at = await point(page, x, y);
  await page.touchscreen.tap(at.x, at.y);
}
function slotPoint(slot: Slot, count: number) {
  const { x, y } = shelfCenter(slot.shelf, count, gameBoardTop(count));
  return { x: x + (slot.slot - 1) * 63, y: y + 6 };
}

async function gameControl(page: Page, index: number, shelves = 3, input: 'click' | 'tap' = 'click') {
  const arcade = await page.locator('canvas').getAttribute('aria-label');
  const controls = columns(arcade === 'Arcade' || arcade === 'Аркада' ? 2 : 3, 12);
  await (input === 'tap' ? tap : click)(page, controls.center(index), gameControlsY(shelves, gameBoardTop(shelves)));
}

async function inputMove(page: Page, move: Move, type: 'click' | 'tap' | 'drag', count = LEVELS[0].board.length) {
  const from = slotPoint(move.from, count);
  const to = slotPoint(move.to, count);
  if (type === 'drag') {
    const origin = await point(page, from.x, from.y);
    const finish = await point(page, to.x, to.y);
    await page.mouse.move(origin.x, origin.y);
    await page.mouse.down();
    await page.mouse.move(finish.x, finish.y, { steps: 6 });
    await page.mouse.up();
  } else {
    const act = type === 'tap' ? tap : click;
    await act(page, from.x, from.y);
    await act(page, to.x, to.y);
  }
}

async function titleInk(page: Page, label: string): Promise<number> {
  await expect(canvas(page, label)).toBeVisible();
  const start = await point(page, 40, 70);
  const end = await point(page, 440, 131);
  const image = await loadImage(await page.screenshot({
    clip: { x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y },
    scale: 'css',
  }));
  const context = createCanvas(image.width, image.height).getContext('2d');
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, image.width, image.height).data;
  let count = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i] < 120 && pixels[i + 1] < 98 && pixels[i + 2] < 89) count++;
  }
  return count;
}

function readSave(page: Page): Promise<Snapshot> {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), saveKey);
}

async function observeCanvasText(page: Page) {
  await page.addInitScript(() => {
    window.canvasText = [];
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      window.canvasText.push(text);
      fillText.call(this, text, x, y, maxWidth);
    };
  });
}

function takeCanvasText(page: Page): Promise<string[]> {
  return page.evaluate(() => window.canvasText.splice(0).filter((text, index, lines) => text !== lines[index - 1]));
}

async function openCampaign(page: Page) {
  await expect(canvas(page, 'Main menu')).toBeVisible();
  await click(page, 240, 590);
  await expect(canvas(page, 'Campaign')).toBeVisible();
}

async function enter(page: Page) {
  await openCampaign(page);
  await click(page, 240, campaignLayout.primaryY);
  await expect(canvas(page, 'Level')).toBeVisible();
}

async function completeFirst(page: Page) {
  for (const [index, move] of LEVELS[0].solution.entries()) {
    // This fixed wait covers both match and stock animations before the next input.
    if (index) await page.waitForTimeout(440);
    await inputMove(page, move, 'click');
  }
  await expect(canvas(page, 'Shelves cleared!')).toBeVisible();
}

async function mocked(page: Page, locale = 'en') {
  await page.addInitScript(lang => {
    const mock: MockSdk = { calls: [], events: {}, interstitial: [], rewarded: [], shift: 0 };
    Object.assign(window, {
      studioMock: mock,
      YaGames: { init: async () => {
        mock.calls.push('init');
        return {
          environment: { i18n: { lang } },
          features: {
            LoadingAPI: { ready: () => mock.calls.push('ready') },
            GameplayAPI: { start: () => mock.calls.push('start'), stop: () => mock.calls.push('stop') },
          },
          on: (event: string, listener: () => void) => { mock.events[event] = listener; },
          adv: {
            showFullscreenAdv: ({ callbacks }: { callbacks: AdCallbacks }) => mock.interstitial.push(callbacks),
            showRewardedVideo: ({ callbacks }: { callbacks: AdCallbacks }) => mock.rewarded.push(callbacks),
          },
        };
      } },
    });
    const clock = performance.now.bind(performance);
    Object.defineProperty(performance, 'now', { value: () => clock() + mock.shift });
  }, locale);
}

function mockValue<T>(page: Page, fn: (mock: MockSdk) => T): Promise<T> {
  return page.evaluate(new Function(`return (${fn.toString()})(window.studioMock)`) as () => T);
}

test('menu, chapter locks, drag, tap, valid save, reload, undo, restart and victory', async ({ page }) => {
  const errors: string[] = [];
  const audioRequests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.includes('/assets/audio/')) audioRequests.push(request.url());
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => { if (response.status() >= 400) errors.push(response.url()); });
  await page.goto('./');
  await expect(canvas(page, 'Main menu')).toBeVisible();

  await openCampaign(page);
  await click(page, 240, campaignLayout.levelsY);
  await expect(canvas(page, 'Level selection')).toBeVisible();
  await click(page, 379, 148);
  await click(page, 142, 350);
  await expect(canvas(page, 'Level selection')).toBeVisible();
  expect(await readSave(page)).toBeNull();
  await click(page, 101, 148);
  await click(page, 142, 350);
  await expect(canvas(page, 'Level')).toBeVisible();

  const move = LEVELS[0].solution[0];
  const occupied = LEVELS[0].board.flatMap((shelf, i) => shelf.front.flatMap((good, j) =>
    good ? [{ shelf: i, slot: j }] : [])).find(at => at.shelf !== move.from.shelf)!;
  await inputMove(page, { from: move.from, to: occupied }, 'drag');
  expect((await readSave(page))?.active?.moves).toEqual([]);
  await inputMove(page, move, 'drag');
  await expect.poll(async () => (await readSave(page))?.active?.moves).toEqual([move]);
  await page.reload();
  await enter(page);
  await gameControl(page, 0);
  expect((await readSave(page))?.active?.moves).toEqual([]);
  await inputMove(page, move, 'click');
  await expect.poll(async () => (await readSave(page))?.active?.moves).toEqual([move]);
  await page.waitForTimeout(440);
  await gameControl(page, 1);
  await expect(canvas(page, 'Restart this level?')).toBeVisible();
  await click(page, 333, 474);
  expect((await readSave(page))?.active?.moves).toEqual([]);
  await completeFirst(page);
  expect((await readSave(page))?.cleared).toEqual([1]);
  await click(page, 240, 564);
  await expect(canvas(page, 'Level')).toBeVisible();
  expect((await readSave(page))?.active?.level).toBe(2);
  expect(errors).toEqual([]);
  if (!audioAssets.enabled) expect(audioRequests).toEqual([]);
});

test('campaign opens the next level, resumes its moves and preserves them when a switch is cancelled', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 });
  await observeCanvasText(page);
  await mocked(page, 'ru');
  const cleared = LEVELS.slice(0, 10).map(level => level.id);
  await page.addInitScript(({ key, cleared }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 2, cleared }));
  }, { key: saveKey, cleared });
  await page.goto('./');
  await expect(canvas(page, 'Главное меню')).toBeVisible();
  expect(await takeCanvasText(page)).toEqual(['Каждый товар на своём месте', 'Аркада', 'Кампания', 'Настройки', 'Как играть']);
  await expect(page).toHaveTitle('Три на полке');
  await expect(page.locator('main')).toHaveAttribute('aria-label', 'Три на полке');
  await click(page, 240, 590);
  await expect(canvas(page, 'Кампания')).toBeVisible();
  expect(await takeCanvasText(page)).toContain('Играть');
  await click(page, 240, campaignLayout.primaryY);
  await expect(canvas(page, 'Уровень')).toBeVisible();
  const { id, board, solution: [move] } = LEVELS[10];
  expect((await readSave(page))?.active).toEqual({ level: id, moves: [] });
  await inputMove(page, move, 'click', board.length);
  await expect(canvas(page, 'Уровень')).toHaveAttribute('aria-busy', 'false');
  const active = { level: id, moves: [move] };
  expect((await readSave(page))?.active).toEqual(active);
  await click(page, navigation.backX, gameHeaderY(board.length));
  await expect(canvas(page, 'Главное меню')).toBeVisible();
  await click(page, 240, 590);
  await expect(canvas(page, 'Кампания')).toBeVisible();
  expect(await takeCanvasText(page)).toContain('Продолжить · Уровень 11');
  await click(page, 240, campaignLayout.levelsY);
  await expect(canvas(page, 'Выбор уровня')).toBeVisible();
  await click(page, 338, 492);
  await expect(canvas(page, 'Сменить уровень?')).toBeVisible();
  await click(page, 146, 474);
  await expect(canvas(page, 'Выбор уровня')).toBeVisible();
  expect((await readSave(page))?.active).toEqual(active);
  await click(page, navigation.backX, navigation.y);
  await expect(canvas(page, 'Кампания')).toBeVisible();
  await click(page, navigation.backX, navigation.y);
  await expect(canvas(page, 'Главное меню')).toBeVisible();
  await click(page, 142, 687);
  await expect(canvas(page, 'Настройки')).toBeVisible();
  await click(page, 334, 325);
  await expect(canvas(page, 'Settings')).toBeVisible();
  await click(page, 240, 566);
  await expect(canvas(page, 'Main menu')).toBeVisible();
  expect(await takeCanvasText(page)).toEqual(expect.arrayContaining(['Every item in its place', 'Arcade', 'Campaign']));
  await expect(page).toHaveTitle('Three on a Shelf');
  await expect(page.locator('main')).toHaveAttribute('aria-label', 'Three on a Shelf');
  await openCampaign(page);
  expect(await takeCanvasText(page)).toContain('Continue · Level 11');
  await click(page, 240, campaignLayout.primaryY);
  await expect(canvas(page, 'Level')).toBeVisible();
  expect((await readSave(page))?.active).toEqual(active);
  await gameControl(page, 0, board.length);
  expect((await readSave(page))?.active).toEqual({ level: id, moves: [] });
});

test('campaign back routes preserve a replay of cleared level 13 while level 14 is unlocked', async ({ page }) => {
  await mocked(page);
  await observeCanvasText(page);
  const cleared = Array.from({ length: 13 }, (_, index) => index + 1);
  await page.addInitScript(({ key, cleared }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 2, cleared }));
  }, { key: saveKey, cleared });
  await page.goto('./');
  await openCampaign(page);
  const menu = await takeCanvasText(page);
  expect(menu).toContain('Play');
  expect(menu).not.toContain('Back');
  await click(page, 240, 503);
  await expect(canvas(page, 'Campaign')).toBeVisible();
  await click(page, 240, campaignLayout.levelsY);
  await expect(canvas(page, 'Level selection')).toBeVisible();
  await click(page, navigation.backX, navigation.y);
  await expect(canvas(page, 'Campaign')).toBeVisible();
  await click(page, navigation.backX, navigation.y);
  await expect(canvas(page, 'Main menu')).toBeVisible();

  await openCampaign(page);
  await click(page, 240, campaignLayout.levelsY);
  await expect(canvas(page, 'Level selection')).toBeVisible();
  const level = LEVELS[12];
  await click(page, 142, 356);
  await expect(canvas(page, 'Level')).toBeVisible();
  await inputMove(page, level.solution[0], 'drag', level.board.length);
  await expect(canvas(page, 'Level')).toHaveAttribute('aria-busy', 'false');
  const active = { level: 13, moves: [level.solution[0]] };
  expect(await readSave(page)).toMatchObject({ cleared, active });

  await mockValue(page, mock => { mock.shift = 91_000; });
  await click(page, navigation.backX, gameHeaderY(level.board.length));
  await expect(canvas(page, 'Main menu')).toBeVisible();
  expect(await readSave(page)).toMatchObject({ cleared, active });
  expect(await mockValue(page, mock => mock.calls)).toEqual(['init', 'ready', 'start', 'stop']);
  expect(await mockValue(page, mock => [mock.interstitial.length, mock.rewarded.length])).toEqual([0, 0]);

  await page.reload();
  await openCampaign(page);
  expect(await takeCanvasText(page)).toContain('Continue · Level 13');
  await click(page, 240, campaignLayout.primaryY);
  await expect(canvas(page, 'Level')).toBeVisible();
  expect(await readSave(page)).toMatchObject({ cleared, active });
  await gameControl(page, 0, level.board.length);
  expect(await readSave(page)).toMatchObject({ cleared, active: { level: 13, moves: [] } });
});

test('a completed campaign offers level selection and can replay level 18', async ({ page }) => {
  await observeCanvasText(page);
  const cleared = LEVELS.map(level => level.id);
  await page.addInitScript(({ key, cleared }) => {
    localStorage.setItem(key, JSON.stringify({ version: 2, cleared }));
  }, { key: saveKey, cleared });
  await page.goto('./');
  await openCampaign(page);
  const text = await takeCanvasText(page);
  expect(text).toContain('You cleared all 18 levels.');
  expect(text).not.toContain('Play');
  await click(page, 240, campaignLayout.primaryY);
  await expect(canvas(page, 'Campaign')).toBeVisible();
  await click(page, 240, campaignLayout.levelsY);
  await expect(canvas(page, 'Level selection')).toBeVisible();
  await click(page, 338, 628);
  await expect(canvas(page, 'Level')).toBeVisible();
  expect(await readSave(page)).toMatchObject({ cleared, active: { level: 18, moves: [] } });
});

test('production loads one texture per art ID and both local font subsets before the menu', async ({ page }) => {
  const responses = new Map<string, { status: number; mime: string }[]>();
  page.on('response', response => {
    const path = new URL(response.url()).pathname.replace(/^\/shelf_sort_studio\//, '');
    const result = { status: response.status(), mime: response.headers()['content-type'] };
    const history = responses.get(path) ?? [];
    history.push(result);
    responses.set(path, history);
  });
  await page.goto('./');
  await expect(canvas(page, 'Main menu')).toBeVisible();
  for (const { webp, fallback } of ART_REFRESH) {
    const installed = existsSync(new URL(`../../dist/${webp}`, import.meta.url));
    const expected = installed ? webp : fallback;
    expect(responses.get(expected), expected).toEqual([{ status: 200, mime: installed ? 'image/webp' : 'image/png' }]);
    expect(responses.has(installed ? fallback : webp)).toBe(false);
  }
  for (const alphabet of ['latin', 'cyrillic']) {
    const fonts = [...responses].filter(([path]) => path.startsWith(`assets/nunito-${alphabet}-wght-normal-`));
    expect(fonts.map(([, history]) => history)).toEqual([[{ status: 200, mime: 'font/woff2' }]]);
  }
  const ready = await page.evaluate(() => [...document.fonts]
    .filter(face => face.family.replaceAll('"', '') === 'Studio Nunito' && face.status === 'loaded').length);
  expect(ready).toBe(2);
});

test('menu logo and accessible game name stay in sync when switching RU → EN → RU', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 873 });
  await mocked(page, 'ru');
  await openWithStudioProbe(page, scene => { window.studioScene = scene; });

  for (const [index, locale] of (['ru', 'en', 'ru'] as const).entries()) {
    if (index > 0) {
      const previous = locale === 'en' ? 'ru' : 'en';
      await click(page, columns(2, 16).center(0), 687);
      await expect(canvas(page, word(previous, 'settings'))).toBeVisible();
      await click(page, locale === 'ru' ? 146 : 334, 325);
      await expect(canvas(page, word(locale, 'settings'))).toBeVisible();
      await click(page, 240, 566);
    }

    await expect(canvas(page, word(locale, 'mainMenu'))).toBeVisible();
    const title = locale === 'ru' ? 'Три на полке' : 'Three on a Shelf';
    await expect(page).toHaveTitle(title);
    await expect(page.locator('main')).toHaveAttribute('aria-label', title);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    const logos = await page.evaluate(() => {
      const [layer] = window.studioScene.children.list as Phaser.GameObjects.Container[];
      const images = layer.list.filter(item => item.type === 'Image') as Phaser.GameObjects.Image[];
      return images.filter(image => image.texture.key.startsWith('wordmark-'))
        .map(({ texture, x, y, displayWidth, displayHeight }) => ({ key: texture.key, x, y, displayWidth, displayHeight }));
    });
    expect(logos).toEqual([{ key: `wordmark-${locale}`, x: 240, y: 134, displayWidth: 352, displayHeight: 144 }]);
  }
});

test('drag renders a single item and restores its source after cancel or invalid drop', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 });
  await page.goto('./');
  await enter(page);

  const move = LEVELS[0].solution[0];
  const origin = slotPoint(move.from, 3);
  const target = slotPoint(move.to, 3);
  const heldAt = { x: 240, y: 235 };
  const occupied = slotPoint({ shelf: 1, slot: 2 }, 3);
  const sample = (at: { x: number; y: number }) => page.screenshot({
    clip: { x: Math.round(at.x) - 12, y: Math.round(at.y) - 12, width: 24, height: 24 }, scale: 'css',
  });
  const sourceBefore = await sample(origin);
  const targetBefore = await sample(target);
  const ghostCenter = { x: heldAt.x, y: heldAt.y - 11 };
  const ghostBefore = await sample(ghostCenter);
  const lift = async () => {
    await page.mouse.move(origin.x, origin.y);
    await page.mouse.down();
    await page.mouse.move(heldAt.x, heldAt.y);
  };

  await lift();
  await expect.poll(async () => (await sample(ghostCenter)).equals(ghostBefore)).toBe(false);
  const sourceDuringDrag = await sample(origin);
  expect(sourceDuringDrag.equals(sourceBefore)).toBe(false);
  await page.locator('canvas').dispatchEvent('pointercancel', { bubbles: true });
  await page.mouse.up();
  await expect.poll(async () => (await sample(origin)).equals(sourceBefore)).toBe(true);
  expect((await sample(ghostCenter)).equals(ghostBefore)).toBe(true);
  expect((await readSave(page))?.active?.moves).toEqual([]);

  await lift();
  await page.mouse.move(occupied.x, occupied.y);
  await page.mouse.up();
  await expect.poll(async () => (await sample(origin)).equals(sourceBefore)).toBe(true);
  expect((await readSave(page))?.active?.moves).toEqual([]);

  await lift();
  await page.mouse.move(target.x, target.y);
  await page.mouse.up();
  await expect.poll(async () => (await readSave(page))?.active?.moves).toEqual([move]);
  // The lifted slot must look exactly like the empty slot after a successful placement.
  await expect.poll(async () => (await sample(origin)).equals(sourceDuringDrag)).toBe(true);
  expect((await sample(target)).equals(targetBefore)).toBe(false);
});

test('stock sits behind the front slots, advances on reveal and restores with Undo and Reload', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 });
  const { board, solution: [first, reveal, next] } = LEVELS[9];
  // Start level 10, with two stock rows and an empty middle slot on the top-left shelf.
  await page.addInitScript(key => {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, JSON.stringify({
      version: 1, locale: 'en', cleared: Array.from({ length: 9 }, (_, i) => i + 1),
      active: { level: 10, moves: [] },
    }));
  }, saveKey);
  await page.goto('./');
  await enter(page);

  const sample = async (shelf: number, x: number, y: number, width: number, height: number) => {
    const middle = slotPoint({ shelf, slot: 1 }, board.length);
    const at = await point(page, middle.x + x, middle.y + y);
    return page.screenshot({ clip: { ...at, width, height }, scale: 'css' });
  };
  const stockShelf = () => sample(0, -92, -49, 185, 86);
  const rearCenter = (shelf: number) => sample(shelf, -9, -40, 28, 21);
  const initial = await stockShelf();
  const stockInEmptySlot = await rearCenter(0);
  expect(stockInEmptySlot.equals(await rearCenter(2))).toBe(false);

  // A drag from the visible stock of an empty front slot cannot move the stock.
  const rear = slotPoint({ shelf: 0, slot: 1 }, board.length);
  const target = slotPoint(first.to, board.length);
  await page.mouse.move(rear.x + 5, rear.y - 25);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 6 });
  await page.mouse.up();
  expect((await readSave(page))?.active?.moves).toEqual([]);
  // Cancelling a drag from a front item clears the gesture before it can place the item.
  const origin = slotPoint(first.from, board.length);
  await page.mouse.move(origin.x, origin.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y);
  await page.evaluate(() => document.querySelector('canvas')!.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true })));
  await page.mouse.up();
  expect((await readSave(page))?.active?.moves).toEqual([]);

  const intoStockShelf: Move = { from: { shelf: 1, slot: 0 }, to: { shelf: 0, slot: 1 } };
  await inputMove(page, intoStockShelf, 'click', board.length);
  await expect.poll(async () => (await readSave(page))?.active?.moves).toEqual([intoStockShelf]);
  await gameControl(page, 0, board.length);
  await expect.poll(async () => (await stockShelf()).equals(initial)).toBe(true);

  await inputMove(page, first, 'drag', board.length);
  await expect.poll(async () => (await rearCenter(0)).equals(stockInEmptySlot)).toBe(true);
  const partial = await stockShelf();
  expect(partial.equals(initial)).toBe(false);
  await gameControl(page, 0, board.length);
  await expect.poll(async () => (await stockShelf()).equals(initial)).toBe(true);

  await inputMove(page, first, 'click', board.length);
  await expect.poll(async () => (await stockShelf()).equals(partial)).toBe(true);

  const undoControl = () => page.screenshot({ clip: { x: 40, y: gameControlsY(board.length, gameBoardTop(board.length)) - 18, width: 90, height: 37 }, scale: 'css' });
  const undoReady = await undoControl();
  const taps = (move: Move) => [move.from, move.to].map(slot => slotPoint(slot, board.length));
  // Dispatch both moves in one browser task so the second lands before the reveal can advance.
  await page.locator('canvas').evaluate((element, coordinates) => {
    for (const { x, y } of coordinates) {
      const event = { bubbles: true, clientX: x, clientY: y, button: 0 };
      element.dispatchEvent(new MouseEvent('mousedown', { ...event, buttons: 1 }));
      element.dispatchEvent(new MouseEvent('mouseup', event));
    }
  }, [...taps(reveal), ...taps(next)]);
  expect((await readSave(page))?.active?.moves).toEqual([first, reveal]);
  await expect.poll(async () => (await undoControl()).equals(undoReady)).toBe(true);
  const revealed = await stockShelf();
  expect(revealed.equals(partial)).toBe(false);

  await inputMove(page, next, 'click', board.length);
  await expect.poll(async () => (await readSave(page))?.active?.moves).toEqual([first, reveal, next]);
  await expect.poll(async () => (await stockShelf()).equals(revealed)).toBe(false);
  await gameControl(page, 0, board.length);
  await expect.poll(async () => (await stockShelf()).equals(revealed)).toBe(true);
  await gameControl(page, 0, board.length);
  await expect.poll(async () => (await stockShelf()).equals(partial)).toBe(true);
  await inputMove(page, reveal, 'click', board.length);
  await expect.poll(async () => (await stockShelf()).equals(revealed)).toBe(true);

  await page.reload();
  await enter(page);
  await expect.poll(async () => (await stockShelf()).equals(revealed)).toBe(true);
});

test('SDK locale precedes the first frame and manual language and both volume controls survive reload', async ({ page }) => {
  await mocked(page, 'ru');
  await page.goto('./');
  await expect(canvas(page, 'Главное меню')).toBeVisible();
  await expect.poll(() => titleInk(page, 'Главное меню')).toBeGreaterThan(250);
  await expect(page.locator('html')).toHaveAttribute('lang', 'ru');
  await expect.poll(() => mockValue(page, mock => mock.calls)).toEqual(['init', 'ready']);
  await click(page, 142, 687);
  await expect(canvas(page, 'Настройки')).toBeVisible();
  await click(page, 334, 325);
  await expect(canvas(page, 'Settings')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await click(page, 158, 414);
  await click(page, 319, 498);
  const save = await readSave(page);
  expect(save?.locale).toBe('en');
  expect(save?.volumes.music).toBeCloseTo(0.25, 1);
  expect(save?.volumes.effects).toBeCloseTo(0.75, 1);
  await page.reload();
  await expect(canvas(page, 'Main menu')).toBeVisible();
  await expect.poll(() => titleInk(page, 'Main menu')).toBeGreaterThan(250);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  expect((await readSave(page))?.volumes).toEqual(save?.volumes);
});

test('SDK pauses and background state overlap, rewarded is voluntary, no-fill and duplicate callbacks settle safely', async ({ page }) => {
  await mocked(page);
  await page.goto('./');
  await enter(page);
  await expect.poll(() => mockValue(page, mock => mock.calls)).toEqual(['init', 'ready', 'start']);
  await mockValue(page, mock => mock.events.game_api_pause());
  expect(await mockValue(page, mock => mock.calls.at(-1))).toBe('stop');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await mockValue(page, mock => mock.events.game_api_resume());
  await inputMove(page, LEVELS[0].solution[0], 'click');
  expect((await readSave(page))?.active?.moves).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  expect(await mockValue(page, mock => mock.calls.at(-1))).toBe('start');

  await gameControl(page, 2);
  await expect(canvas(page, 'See the next move?')).toBeVisible();
  await click(page, 333, 474);
  await expect.poll(() => mockValue(page, mock => mock.rewarded.length)).toBe(1);
  await mockValue(page, mock => {
    mock.rewarded[0].onClose(false);
    mock.rewarded[0].onRewarded();
  });
  await expect(canvas(page, 'Level')).toBeVisible();
  expect((await readSave(page))?.active?.moves).toEqual([]);
  await gameControl(page, 2);
  await click(page, 333, 474);
  await expect.poll(() => mockValue(page, mock => mock.rewarded.length)).toBe(2);
  await mockValue(page, mock => {
    mock.rewarded[1].onOpen();
    mock.rewarded[1].onRewarded();
    mock.rewarded[1].onRewarded();
    mock.rewarded[1].onClose();
    mock.rewarded[1].onError();
  });
  await expect.poll(() => mockValue(page, mock => mock.calls.at(-1))).toBe('start');

  await mockValue(page, mock => { mock.shift = 91_000; });
  expect(await mockValue(page, mock => mock.interstitial.length)).toBe(0);
  await completeFirst(page);
  await expect.poll(() => mockValue(page, mock => mock.interstitial.length)).toBe(1);
  await click(page, 240, 564);
  await expect(canvas(page, 'Shelves cleared!')).toBeVisible();
  await mockValue(page, mock => {
    mock.interstitial[0].onClose(false);
    mock.interstitial[0].onClose(true);
  });
  await click(page, 240, 564);
  await expect(canvas(page, 'Level')).toBeVisible();
});


async function seededEndless(page: Page, seed: number) {
  await page.addInitScript(seed => {
    const original = crypto.getRandomValues.bind(crypto);
    let next = seed;
    Object.defineProperty(crypto, 'getRandomValues', { value: (buffer: ArrayBufferView) => {
      if (buffer instanceof Uint32Array && buffer.length === 1) {
        buffer[0] = next++;
        return buffer;
      }
      return original(buffer);
    } });
  }, seed);
}

async function savedForRestock(page: Page) {
  const position = restockSave();
  await page.addInitScript(({ key, endless }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 2, endless }));
  }, { key: saveKey, endless: position });
  return position;
}

async function endlessTurn(page: Page, move: Move, input: 'click' | 'tap' | 'drag' = 'click') {
  await expect(page.locator('canvas')).toHaveAttribute('aria-busy', 'false');
  await inputMove(page, move, input, 6);
}

test('a plain move animates a partial rear row in its own slots at 480×800', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 });
  await seededEndless(page, moveSupplySeed);
  await page.goto('./');
  await expect(canvas(page, 'Main menu')).toBeVisible();
  await click(page, 240, 501);
  const screen = canvas(page, 'Arcade');
  await expect(screen).toBeVisible();

  const model = EndlessSession.start(moveSupplySeed);
  for (const move of moveSupplyPath.slice(0, -1)) {
    expect(model.move(move)?.supplied).toEqual([]);
    await endlessTurn(page, move);
    await expect.poll(async () => (await readSave(page))?.endless).toEqual(model.snapshot());
  }
  await expect(screen).toHaveAttribute('aria-busy', 'false');

  const move = moveSupplyPath.at(-1)!;
  const supply = model.move(move)!;
  expect(supply.events).toEqual([]);
  expect(supply.stock.checks.map(check => check.status)).toEqual(['limit', 'solved']);
  const shelf = supply.supplied.find(index => model.board[index].stock[0].filter(Boolean).length === 1)!;
  const rear = model.board[shelf].stock[0];
  expect(rear.filter(Boolean)).toHaveLength(1);
  const sample = async (slot: number) => {
    const center = slotPoint({ shelf, slot }, model.board.length);
    const corner = await point(page, center.x - 9, center.y - 43);
    return page.screenshot({ clip: { ...corner, width: 28, height: 19 }, scale: 'css' });
  };
  const before = await Promise.all(rear.map((_, slot) => sample(slot)));
  // Observe the lock even when browser screenshot or input round trips exceed the animation duration.
  await screen.evaluate(node => {
    const observer = new MutationObserver(changes => {
      if (node.getAttribute('aria-busy') === 'true' || changes.some(change => change.oldValue === 'true')) {
        node.setAttribute('data-test-stock-animated', 'true');
        observer.disconnect();
      }
    });
    observer.observe(node, { attributeFilter: ['aria-busy'], attributeOldValue: true });
  });
  await endlessTurn(page, move);
  await expect(screen).toHaveAttribute('data-test-stock-animated', 'true');
  await expect(screen).toHaveAttribute('aria-busy', 'false');
  await expect.poll(async () => (await readSave(page))?.endless).toEqual(model.snapshot());
  for (const [slot, good] of rear.entries()) {
    expect((await sample(slot)).equals(before[slot])).toBe(good === null);
  }

  const front = model.board[shelf].front;
  const empty = model.board.flatMap(({ front, stock }, index) => stock.length ? [] :
    front.flatMap((good, slot) => good === null ? [{ shelf: index, slot }] : []));
  for (const [slot, good] of front.entries()) {
    if (!good) continue;
    const expose = { from: { shelf, slot }, to: empty.shift()! };
    expect(model.move(expose)).toBeTruthy();
    await endlessTurn(page, expose);
    await expect.poll(async () => (await readSave(page))?.endless).toEqual(model.snapshot());
  }
  await expect(screen).toHaveAttribute('aria-busy', 'false');
  expect(model.board[shelf]).toEqual({ front: rear, stock: [] });
});

test('Arcade supplies stock, resumes and restores the exact turn with one SDK reward', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 });
  await mocked(page, 'ru');
  await observeCanvasText(page);
  await seededEndless(page, supplySeed);
  await page.addInitScript(() => {
    if (!localStorage.getItem('shelf-sort-studio')) localStorage.setItem('shelf-sort-studio', JSON.stringify({
      version: 1, cleared: [1], active: { level: 2, moves: [] },
    }));
  });
  await page.goto('./');
  await expect(canvas(page, 'Главное меню')).toBeVisible();
  await click(page, 240, 501);
  await expect(canvas(page, 'Аркада')).toBeVisible();
  expect(await takeCanvasText(page)).not.toContain('Выход');
  await click(page, 389, 739);
  await expect(canvas(page, 'Аркада')).toBeVisible();
  const model = EndlessSession.start(supplySeed);
  for (const [index, move] of supplyPath.entries()) {
    expect(model.move(move)).toBeTruthy();
    await endlessTurn(page, move, index === 0 ? 'drag' : 'click');
    await expect.poll(async () => (await readSave(page))?.endless).toEqual(model.snapshot());
  }
  const supplied = model.snapshot();
  expect(supplied.position.lastSupply).toBe(2);
  await expect(canvas(page, 'Аркада')).toHaveAttribute('aria-busy', 'false');

  await click(page, navigation.settingsX, gameHeaderY(6));
  await expect(canvas(page, 'Настройки')).toBeVisible();
  await click(page, 334, 325);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await click(page, 240, 566);
  await expect(canvas(page, 'Arcade')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await gameControl(page, 0, 6);
  await expect(canvas(page, 'Arcade')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));

  await click(page, navigation.backX, navigation.y);
  await expect(canvas(page, 'Main menu')).toBeVisible();
  expect(await mockValue(page, mock => mock.calls.at(-1))).toBe('stop');
  expect(await mockValue(page, mock => [mock.interstitial.length, mock.rewarded.length])).toEqual([0, 0]);
  expect((await readSave(page))?.endless).toEqual(supplied);
  await click(page, 240, 501);
  await expect(canvas(page, 'Arcade')).toBeVisible();
  expect((await readSave(page))?.endless).toEqual(supplied);

  await page.reload();
  await expect(canvas(page, 'Main menu')).toBeVisible();
  await click(page, 240, 501);
  await expect(canvas(page, 'Arcade')).toBeVisible();
  expect((await readSave(page))?.endless).toEqual(supplied);
  await gameControl(page, 0, 6);
  await expect(canvas(page, 'Undo the last move?')).toBeVisible();
  await click(page, 146, 474);
  await expect(canvas(page, 'Arcade')).toBeVisible();
  expect(await mockValue(page, mock => mock.rewarded.length)).toBe(0);
  expect((await readSave(page))?.endless).toEqual(supplied);

  const request = async (count: number) => {
    await gameControl(page, 0, 6);
    await expect(canvas(page, 'Undo the last move?')).toBeVisible();
    await click(page, 333, 474);
    await expect.poll(() => mockValue(page, mock => mock.rewarded.length)).toBe(count);
    await expect(page.locator('canvas')).toHaveAttribute('aria-busy', 'true');
    expect(await mockValue(page, mock => mock.calls.at(-1))).toBe('stop');
  };
  await request(1);
  await mockValue(page, mock => {
    mock.rewarded[0].onClose(false);
    mock.rewarded[0].onRewarded();
  });
  await expect(canvas(page, 'Arcade')).toHaveAttribute('aria-description', 'Ad unavailable. Try again later.');
  expect((await readSave(page))?.endless).toEqual(supplied);
  await request(2);
  await mockValue(page, mock => {
    mock.rewarded[1].onOpen();
    mock.rewarded[1].onClose(true);
  });
  await expect(canvas(page, 'Arcade')).toBeVisible();
  expect((await readSave(page))?.endless).toEqual(supplied);
  await request(3);
  await mockValue(page, mock => {
    mock.rewarded[2].onOpen();
    mock.rewarded[2].onError('ad unavailable');
    mock.rewarded[2].onRewarded();
    mock.rewarded[2].onClose(true);
  });
  await expect(canvas(page, 'Arcade')).toBeVisible();
  expect((await readSave(page))?.endless).toEqual(supplied);

  await request(4);
  await mockValue(page, mock => {
    mock.events.game_api_pause();
    mock.rewarded[3].onOpen();
    mock.rewarded[3].onRewarded();
    mock.rewarded[3].onRewarded();
    mock.rewarded[3].onClose(true);
    mock.rewarded[3].onClose(true);
  });
  expect(model.undo()).toBe(true);
  await expect.poll(async () => (await readSave(page))?.endless).toEqual(model.snapshot());
  expect(await mockValue(page, mock => mock.calls.at(-1))).toBe('stop');
  await mockValue(page, mock => mock.events.game_api_resume());
  await expect.poll(() => mockValue(page, mock => mock.calls.at(-1))).toBe('start');
  await endlessTurn(page, supplyPath.at(-1)!);
  await expect.poll(async () => (await readSave(page))?.endless).toEqual(supplied);
  expect((await readSave(page))?.active).toEqual({ level: 2, moves: [] });
  expect((await readSave(page))?.cleared).toEqual([1]);
  expect(await mockValue(page, mock => mock.interstitial.length)).toBe(0);
});

test('Arcade offers rewarded Undo at defeat and retires the finished run when leaving', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 800 });
  await mocked(page);
  await seededEndless(page, lossSeed);
  await observeCanvasText(page);
  await page.addInitScript(key => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 2, endlessRecord: 300 }));
  }, saveKey);
  await page.goto('./');
  await expect(canvas(page, 'Main menu')).toBeVisible();
  await click(page, 240, 501);
  await expect(canvas(page, 'Arcade')).toBeVisible();
  const model = EndlessSession.start(lossSeed);
  for (const move of lossPath) {
    expect(model.move(move)).toBeTruthy();
    await endlessTurn(page, move);
    await expect.poll(async () => (await readSave(page))?.endless).toEqual(model.snapshot());
  }
  await expect(canvas(page, 'The shelves are full')).toHaveAttribute('aria-busy', 'false');
  expect(model.lost).toBe(true);
  expect((await takeCanvasText(page)).join(' ')).toContain('There are no moves left. Score · 0 Best score · 300');
  await click(page, 240, 444);
  await expect(canvas(page, 'Undo the last move?')).toBeVisible();
  await click(page, 333, 474);
  await expect.poll(() => mockValue(page, mock => mock.rewarded.length)).toBe(1);
  await mockValue(page, mock => {
    mock.rewarded[0].onRewarded();
    mock.rewarded[0].onClose(true);
  });
  await expect(canvas(page, 'Arcade')).toBeVisible();
  expect(model.undo()).toBe(true);
  expect((await readSave(page))?.endless).toEqual(model.snapshot());
  await endlessTurn(page, lossPath.at(-1)!);
  await expect(canvas(page, 'The shelves are full')).toBeVisible();
  await takeCanvasText(page);
  await click(page, 240, 574);
  await expect(canvas(page, 'Main menu')).toBeVisible();
  expect(await takeCanvasText(page)).not.toContain('CONTINUE');
  expect(await readSave(page)).toMatchObject({ endless: null, endlessRecord: 300 });
  await click(page, 240, 501);
  await expect(canvas(page, 'Arcade')).toBeVisible();
  expect(await readSave(page)).toMatchObject({
    endless: EndlessSession.start(lossSeed + 1).snapshot(), endlessRecord: 300,
  });
  await page.reload();
  await expect(canvas(page, 'Main menu')).toBeVisible();
  await click(page, 240, 501);
  await expect(canvas(page, 'Arcade')).toBeVisible();
  expect((await readSave(page))?.endless).toEqual(EndlessSession.start(lossSeed + 1).snapshot());
  expect(await mockValue(page, mock => mock.interstitial.length)).toBe(0);
});

test('Arcade retains the final score when starting over or reloading a lost save', async ({ page }) => {
  await seededEndless(page, lossSeed + 1);
  const model = EndlessSession.start(lossSeed);
  for (const move of lossPath.slice(0, -1)) expect(model.move(move)).toBeTruthy();
  const scored = model.snapshot();
  const beforeLoss = { ...scored, position: { ...scored.position, matches: 3 } };
  await page.addInitScript(({ key, endless }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 2, endless }));
  }, { key: saveKey, endless: beforeLoss });
  await page.goto('./');
  await expect(canvas(page, 'Main menu')).toBeVisible();
  await click(page, 240, 501);
  await expect(canvas(page, 'Arcade')).toBeVisible();
  await endlessTurn(page, lossPath.at(-1)!);
  await expect(canvas(page, 'The shelves are full')).toBeVisible();
  const lost = (await readSave(page))?.endless;
  expect(lost?.position.matches).toBe(3);
  await click(page, 240, 509);
  await expect(canvas(page, 'Arcade')).toBeVisible();
  expect(await readSave(page)).toMatchObject({
    endless: EndlessSession.start(lossSeed + 1).snapshot(), endlessRecord: 300,
  });

  await page.evaluate(({ key, endless }) => {
    localStorage.setItem(key, JSON.stringify({ version: 2, endless, endlessRecord: 100 }));
  }, { key: saveKey, endless: lost });
  await page.reload();
  await expect(canvas(page, 'Main menu')).toBeVisible();
  expect(await readSave(page)).toMatchObject({ endless: null, endlessRecord: 300 });
  await click(page, 240, 501);
  await expect(canvas(page, 'Arcade')).toBeVisible();
  expect(await readSave(page)).toMatchObject({
    endless: EndlessSession.start(lossSeed + 1).snapshot(), endlessRecord: 300,
  });
});

type AudioProbe = {
  decoded: string[];
  events: AudioEffect[];
  effects: string[];
  sharedClipOverlaps: number;
  matchRevealOverlaps: number;
  music?: HTMLMediaElement;
  starts: number;
  contexts: Set<BaseAudioContext>;
  screens: string[];
};
declare global {
  interface Window { studioAudio: AudioProbe; canvasText: string[]; studioScene: Phaser.Scene }
}

async function observeNativeAudio(page: Page) {
  await page.addInitScript(({ musicFile, sharedFile, matchFile }) => {
    const probe: AudioProbe = {
      decoded: [], events: [], effects: [], sharedClipOverlaps: 0, matchRevealOverlaps: 0, starts: 0,
      contexts: new Set(), screens: [],
    };
    window.studioAudio = probe;
    const fileNames = new WeakMap<ArrayBuffer, string>();
    const buffers = new WeakMap<AudioBuffer, string>();
    const arrayBuffer = Response.prototype.arrayBuffer;
    Response.prototype.arrayBuffer = async function () {
      const data = await arrayBuffer.call(this);
      if (this.url.includes('/assets/audio/')) fileNames.set(data, this.url.split('/').at(-1)!);
      return data;
    };
    const decode = BaseAudioContext.prototype.decodeAudioData;
    BaseAudioContext.prototype.decodeAudioData = function (data, success, failure) {
      const file = fileNames.get(data);
      return decode.call(this, data, success, failure).then(buffer => {
        if (file) {
          probe.decoded.push(file);
          buffers.set(buffer, file);
          probe.contexts.add(this);
        }
        return buffer;
      });
    };
    type Clip = { voice: AudioBufferSourceNode; endsAt: number };
    let sharedClip: Clip | undefined;
    let matchClip: Clip | undefined;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      start.apply(this, args);
      const file = this.buffer && buffers.get(this.buffer);
      if (!file || !this.buffer) return;
      const now = this.context.currentTime;
      if (file === sharedFile) {
        if (sharedClip && sharedClip.endsAt > now) probe.sharedClipOverlaps++;
        if (probe.effects.at(-1) === matchFile && matchClip && matchClip.endsAt > now) probe.matchRevealOverlaps++;
        sharedClip = { voice: this, endsAt: now + this.buffer.duration };
      }
      if (file === matchFile) matchClip = { voice: this, endsAt: now + this.buffer.duration };
      probe.effects.push(file);
    };
    const stop = AudioBufferSourceNode.prototype.stop;
    AudioBufferSourceNode.prototype.stop = function (...args) {
      stop.apply(this, args);
      if (sharedClip?.voice === this) sharedClip.endsAt = args[0] ?? this.context.currentTime;
      if (matchClip?.voice === this) matchClip.endsAt = args[0] ?? this.context.currentTime;
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.endsWith('/' + musicFile)) {
        probe.music = this;
        probe.starts += 1;
      }
      return play.call(this);
    };
    new MutationObserver(records => {
      for (const { target } of records) {
        if (!(target instanceof HTMLCanvasElement)) continue;
        const screen = target.getAttribute('aria-label');
        if (screen && probe.screens.at(-1) !== screen) probe.screens.push(screen);
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['aria-label'] });
  }, {
    musicFile: audioAssets.files.background_music,
    sharedFile: audioAssets.files.shelf_reveal,
    matchFile: audioAssets.files.match_three,
  });
}

async function openWithStudioProbe(page: Page, attach: (scene: Phaser.Scene) => void) {
  let releaseEntry!: () => void;
  const phaserReady = new Promise<void>(resolve => { releaseEntry = resolve; });
  // Attach tests to the production scene before the entry module starts it.
  await page.route('**/assets/index-*.js', async route => {
    await phaserReady;
    await route.continue();
  }, { times: 1 });
  try {
    await page.goto('./', { waitUntil: 'commit' });
    await page.locator('link[rel="modulepreload"][href*="/phaser-"]').evaluate(async (link, attachSource) => {
      const exports: Record<string, typeof Phaser> = await import((link as HTMLLinkElement).href);
      const phaser = Object.values(exports).find(value => value?.Scenes?.SceneManager);
      if (!phaser) throw new Error('Phaser scene manager was not found');
      const manager = phaser.Scenes.SceneManager.prototype;
      const start = manager.start;
      const attach = new Function(`return (${attachSource})`)() as (scene: Phaser.Scene) => void;
      manager.start = function (key, data) {
        if (key === 'studio') {
          attach(this.getScene(key));
          manager.start = start;
        }
        return start.call(this, key, data);
      };
    }, attach.toString());
  } finally {
    releaseEntry();
  }
}

function openWithStudioAudioProbe(page: Page) {
  return openWithStudioProbe(page, scene => {
    // Shared OGG files need to be attributed to the actual scene events.
    const { host } = scene as unknown as { host: StudioHost };
    const audio = host.audio;
    host.audio = (...args) => {
      window.studioAudio.events.push(args[0]);
      audio(...args);
    };
  });
}

function musicState(page: Page) {
  return page.evaluate(() => {
    const { music, starts, screens, contexts } = window.studioAudio;
    return {
      starts, screens, time: music?.currentTime ?? 0, paused: music?.paused ?? true,
      attached: music?.hasAttribute('src') ?? false, loop: music?.loop ?? false,
      error: music?.error?.message ?? null, effectsRunning: Array.from(contexts).some(context => context.state === 'running'),
    };
  });
}

function effectsPlayed(page: Page) {
  return page.evaluate(() => window.studioAudio.effects);
}

function audioEvents(page: Page) {
  return page.evaluate(() => window.studioAudio.events);
}

async function waitForEffects(page: Page) {
  const expected = [...new Set(Object.values(audioAssets.files).filter(file => file !== audioAssets.files.background_music))];
  await expect.poll(() => page.evaluate(() => window.studioAudio.decoded.length)).toBe(expected.length);
  expect(await page.evaluate(() => window.studioAudio.decoded.sort())).toEqual(expected.sort());
}

test.describe('original audio playback', () => {
  test.skip(!audioAssets.enabled, 'Original OGG are disabled.');

  test('music starts on the first gesture, stays continuous and resumes after ads and browser pauses', async ({ page, browserName }) => {
    // Chromium also covers Chrome Android's desktop site mode, which has a desktop UA.
    const keepsSource = browserName !== 'chromium';
    const errors: string[] = [];
    const ogg = new Set<string>();
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      const url = new URL(response.url());
      if (response.status() >= 400) errors.push(`${response.status()} ${url.pathname}`);
      if (url.pathname.endsWith('.ogg') && response.ok()) ogg.add(url.pathname.split('/').at(-1)!);
    });
    await mocked(page);
    await observeNativeAudio(page);
    await page.goto('./');
    await expect(canvas(page, 'Main menu')).toBeVisible();
    await waitForEffects(page);
    expect((await musicState(page)).starts).toBe(0);

    await openCampaign(page);
    await click(page, 240, campaignLayout.levelsY);
    await expect(canvas(page, 'Level selection')).toBeVisible();
    await expect.poll(async () => (await musicState(page)).time).toBeGreaterThan(0.1);
    const before = await musicState(page);
    expect(before).toMatchObject({ starts: 1, loop: true, paused: false, error: null });
    await click(page, 142, 350);
    await expect(canvas(page, 'Level')).toBeVisible();
    await click(page, navigation.backX, gameHeaderY(3));
    await expect(canvas(page, 'Main menu')).toBeVisible();
    const after = await musicState(page);
    expect(after.screens.slice(-5)).toEqual(['Main menu', 'Campaign', 'Level selection', 'Level', 'Main menu']);
    expect(after.starts).toBe(1);
    await expect.poll(async () => (await musicState(page)).time).toBeGreaterThan(before.time);

    // Seek once to make a restart from zero distinguishable from a genuine resume.
    await page.evaluate(() => { window.studioAudio.music!.currentTime = 12; });
    await expect.poll(async () => (await musicState(page)).time).toBeGreaterThan(12.1);
    await enter(page);
    await click(page, navigation.settingsX, gameHeaderY(3));
    await expect(canvas(page, 'Settings')).toBeVisible();
    await click(page, 146, 325);
    await expect(canvas(page, 'Настройки')).toBeVisible();
    await click(page, 334, 325);
    await expect(canvas(page, 'Settings')).toBeVisible();
    await click(page, 240, 566);
    await expect(canvas(page, 'Level')).toBeVisible();
    expect(await musicState(page)).toMatchObject({ starts: 1, attached: true, paused: false });
    await gameControl(page, 2);
    await expect(canvas(page, 'See the next move?')).toBeVisible();
    await click(page, 333, 474);
    await expect.poll(() => mockValue(page, mock => mock.rewarded.length)).toBe(1);
    await expect.poll(async () => (await musicState(page)).effectsRunning).toBe(false);
    expect(await musicState(page)).toMatchObject({ starts: 1, attached: keepsSource, paused: true });
    await mockValue(page, mock => {
      mock.rewarded[0].onClose(false);
      mock.rewarded[0].onClose(true);
    });
    await expect.poll(async () => (await musicState(page)).time).toBeGreaterThan(12.1);
    expect(await musicState(page)).toMatchObject({ starts: 2, attached: true, paused: false });

    await mockValue(page, mock => { mock.events.game_api_pause(); mock.events.game_api_pause(); });
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await mockValue(page, mock => { mock.events.game_api_resume(); mock.events.game_api_resume(); });
    expect(await musicState(page)).toMatchObject({ starts: 2, attached: keepsSource, paused: true });
    await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
    await expect.poll(async () => (await musicState(page)).time).toBeGreaterThan(12.1);
    expect(await musicState(page)).toMatchObject({ starts: 3, error: null, paused: false });

    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    expect(await musicState(page)).toMatchObject({ starts: 3, attached: keepsSource, paused: true });
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(async () => (await musicState(page)).time).toBeGreaterThan(12.1);
    expect(await musicState(page)).toMatchObject({ starts: 4, error: null, paused: false });

    // Mobile foregrounding can deliver visibilitychange without a new focus event.
    await page.evaluate(() => {
      Object.defineProperty(document, 'hasFocus', { value: () => false });
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('blur'));
    });
    expect(await musicState(page)).toMatchObject({ starts: 4, attached: keepsSource, paused: true });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(async () => (await musicState(page)).time).toBeGreaterThan(12.1);
    expect(await musicState(page)).toMatchObject({ starts: 5, error: null, paused: false });

    await completeFirst(page);
    await click(page, 240, 564);
    await expect(canvas(page, 'Level')).toBeVisible();
    expect(await musicState(page)).toMatchObject({ starts: 5, attached: true, paused: false });
    expect([...ogg].sort()).toEqual([...new Set(Object.values(audioAssets.files))].sort());
    expect(errors).toEqual([]);
  });

  test('an early action stays interactive and a sound still loading never plays late', async ({ page }) => {
    let releaseClickAsset = () => {};
    const blocked = new Promise<void>(resolve => { releaseClickAsset = resolve; });
    await page.route(`**/assets/audio/${audioAssets.files.ui_click}`, async route => {
      await blocked;
      await route.continue();
    });
    await observeNativeAudio(page);
    await page.goto('./');
    await expect(canvas(page, 'Main menu')).toBeVisible();
    await openCampaign(page);
    await click(page, 240, campaignLayout.levelsY);
    await expect(canvas(page, 'Level selection')).toBeVisible();
    await expect.poll(async () => (await musicState(page)).effectsRunning).toBe(true);
    releaseClickAsset();
    await waitForEffects(page);
    expect(await effectsPlayed(page)).toEqual([]);
    await click(page, 142, 350);
    await expect(canvas(page, 'Level')).toBeVisible();
    await expect.poll(() => effectsPlayed(page)).toEqual([audioAssets.files.ui_click]);
  });

  test('each board action, control and victory plays exactly its effects with real Web Audio', async ({ page }) => {
    const files = audioAssets.files;
    await mocked(page);
    await observeNativeAudio(page);
    await openWithStudioAudioProbe(page);
    await expect(canvas(page, 'Main menu')).toBeVisible();
    await waitForEffects(page);
    await click(page, 24, 24);
    await expect.poll(async () => (await musicState(page)).effectsRunning).toBe(true);
    await enter(page);
    const menuSounds = await effectsPlayed(page);
    expect(menuSounds).toEqual([files.ui_click, files.ui_click]);
    const level = LEVELS[0];
    const move = level.solution[0];
    const occupied = level.board.flatMap((shelf, i) => shelf.front.flatMap((good, j) =>
      good ? [{ shelf: i, slot: j }] : [])).find(at => at.shelf !== move.from.shelf)!;
    await inputMove(page, { from: move.from, to: occupied }, 'drag');
    expect((await effectsPlayed(page)).slice(menuSounds.length)).toEqual([files.item_pickup, files.item_invalid]);

    const beforeCancel = (await effectsPlayed(page)).length;
    const from = slotPoint(move.from, level.board.length);
    const to = slotPoint(move.to, level.board.length);
    const origin = await point(page, from.x, from.y);
    const target = await point(page, to.x, to.y);
    await page.mouse.move(origin.x, origin.y);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 6 });
    await canvas(page, 'Level').dispatchEvent('pointercancel', { bubbles: true });
    await page.mouse.up();
    expect((await readSave(page))?.active?.moves).toEqual([]);
    expect((await effectsPlayed(page)).slice(beforeCancel)).toEqual([files.item_pickup]);

    const beforeControls = (await effectsPlayed(page)).length;
    const beforeControlEvents = (await audioEvents(page)).length;
    const moveSounds = [files.item_pickup, files.item_place];
    await inputMove(page, move, 'drag');
    expect((await effectsPlayed(page)).slice(beforeControls)).toEqual(moveSounds);
    const nextMove = level.solution[1];
    await inputMove(page, nextMove, 'click');
    expect((await readSave(page))?.active?.moves).toEqual([move, nextMove]);
    expect((await effectsPlayed(page)).slice(beforeControls)).toEqual([...moveSounds, ...moveSounds]);
    expect((await audioEvents(page)).slice(beforeControlEvents)).toEqual([
      'item_pickup', 'item_place', 'item_pickup', 'item_place',
    ]);
    await gameControl(page, 0);
    expect((await readSave(page))?.active?.moves).toEqual([move]);
    await gameControl(page, 0);
    expect((await readSave(page))?.active?.moves).toEqual([]);
    await inputMove(page, move, 'click');
    await gameControl(page, 1);
    await expect(canvas(page, 'Restart this level?')).toBeVisible();
    await click(page, 333, 474);
    await expect(canvas(page, 'Level')).toBeVisible();
    expect((await readSave(page))?.active?.moves).toEqual([]);
    expect((await effectsPlayed(page)).slice(beforeControls)).toEqual([
      ...moveSounds, ...moveSounds, files.ui_click, files.ui_click,
      ...moveSounds, files.ui_click, files.ui_click,
    ]);

    await mockValue(page, mock => { mock.shift = 91_000; });
    const start = (await effectsPlayed(page)).length;
    const eventStart = (await audioEvents(page)).length;
    await completeFirst(page);
    await expect.poll(() => mockValue(page, mock => mock.interstitial.length)).toBe(1);
    const matchSounds = [files.item_pickup, files.match_three];
    const winSounds = [...moveSounds, ...moveSounds, ...matchSounds, ...matchSounds];
    expect((await effectsPlayed(page)).slice(start)).toEqual(winSounds);
    expect((await audioEvents(page)).slice(eventStart)).toEqual([
      'item_pickup', 'item_place', 'item_pickup', 'item_place',
      'item_pickup', 'match_three', 'item_pickup', 'match_three',
    ]);
    await mockValue(page, mock => {
      const ad = mock.interstitial[0];
      ad.onClose(true);
      ad.onClose(false);
      ad.onError();
    });
    await expect.poll(async () => (await effectsPlayed(page)).slice(start)).toEqual([...winSounds, files.level_complete]);
    await click(page, 240, 564);
    await expect(canvas(page, 'Level')).toBeVisible();
    expect((await readSave(page))?.active?.level).toBe(2);
    await mockValue(page, mock => mock.interstitial[0].onClose(true));
    expect((await effectsPlayed(page)).slice(start)).toEqual([...winSounds, files.level_complete, files.ui_click]);
  });

  test('quick valid UI presses each play once while clicks outside live buttons stay silent', async ({ page }) => {
    await observeNativeAudio(page);
    await page.goto('./');
    await expect(canvas(page, 'Main menu')).toBeVisible();
    await waitForEffects(page);
    await click(page, 24, 24);
    await expect.poll(async () => (await musicState(page)).effectsRunning).toBe(true);
    const campaign = await point(page, 240, 590);
    await page.mouse.dblclick(campaign.x, campaign.y);
    await expect(canvas(page, 'Campaign')).toBeVisible();
    expect(await effectsPlayed(page)).toEqual([audioAssets.files.ui_click]);
    await click(page, 240, campaignLayout.levelsY);
    await expect(canvas(page, 'Level selection')).toBeVisible();
    const laterChapter = await point(page, 240, 148);
    const firstChapter = await point(page, 101, 148);
    await page.mouse.click(laterChapter.x, laterChapter.y);
    // Let Phaser register the redrawn input zones.
    await page.evaluate(() => new Promise(requestAnimationFrame));
    await page.mouse.click(firstChapter.x, firstChapter.y);
    expect(await effectsPlayed(page)).toEqual(Array(4).fill(audioAssets.files.ui_click));
  });

  test.describe('stock cues', () => {
    test('a mixed delivery after a match plays one cue without overlap', async ({ page }) => {
      await savedForRestock(page);
      await observeNativeAudio(page);
      await openWithStudioAudioProbe(page);
      await expect(canvas(page, 'Main menu')).toBeVisible();
      await waitForEffects(page);
      await click(page, 240, 501);
      await expect(canvas(page, 'Arcade')).toBeVisible();
      await expect.poll(async () => (await musicState(page)).effectsRunning).toBe(true);

      const eventStart = (await audioEvents(page)).length;
      const effectStart = (await effectsPlayed(page)).length;
      const from = slotPoint(clearForRestock.from, 6);
      const to = slotPoint(clearForRestock.to, 6);
      await click(page, from.x, from.y);
      await expect.poll(async () => (await effectsPlayed(page)).slice(effectStart)).toEqual([audioAssets.files.item_pickup]);
      await click(page, to.x, to.y);
      await expect(canvas(page, 'Arcade')).toHaveAttribute('aria-busy', 'false');
      const expected: AudioEffect[] = ['item_pickup', 'match_three', 'shelf_reveal'];
      await expect.poll(async () => (await effectsPlayed(page)).slice(effectStart))
        .toEqual(expected.map(effect => audioAssets.files[effect]));
      expect((await audioEvents(page)).slice(eventStart)).toEqual(expected);
      expect(await page.evaluate(() => ({
        pickup: window.studioAudio.sharedClipOverlaps,
        match: window.studioAudio.matchRevealOverlaps,
      }))).toEqual({ pickup: 0, match: 0 });
    });

    const scenarios: {
      title: string; id: number; matches: boolean; setup: Move[]; moveIndex?: number; playSetup?: boolean;
    }[] = [
      { title: 'last item moved from a shelf with one rear row', id: 6, matches: false, setup: [] },
      {
        title: 'last item moved from a shelf with two rear rows',
        id: 10, matches: false, setup: [], moveIndex: 1, playSetup: true,
      },
      { title: 'match then reveal', id: 7, matches: true, setup: [] },
      { title: 'match on a shelf with two rear rows', id: 18, matches: true, setup: [], moveIndex: 1 },
      {
        title: 'match then two simultaneous reveals', id: 7, matches: true,
        setup: [{ from: { shelf: 0, slot: 1 }, to: { shelf: 1, slot: 0 } }],
      },
    ];
    for (const { title, id, matches, setup, moveIndex = 0, playSetup = false } of scenarios) {
      test(`${title} plays one rear-row cue without overlapping samples`, async ({ page }) => {
        const files = audioAssets.files;
        const level = LEVELS[id - 1];
        const move = level.solution[moveIndex];
        const history = [...setup, ...level.solution.slice(0, moveIndex)];
        const savedMoves = playSetup ? setup : history;
        await page.addInitScript(({ key, id, moves }) => {
          localStorage.setItem(key, JSON.stringify({
            version: 1, locale: 'en', cleared: Array.from({ length: id - 1 }, (_, i) => i + 1),
            active: { level: id, moves },
          }));
        }, { key: saveKey, id, moves: savedMoves });
        await observeNativeAudio(page);
        await openWithStudioAudioProbe(page);
        await expect(canvas(page, 'Main menu')).toBeVisible();
        await waitForEffects(page);
        await enter(page);
        await expect.poll(async () => (await musicState(page)).effectsRunning).toBe(true);

        for (const priorMove of history.slice(savedMoves.length)) {
          const start = (await effectsPlayed(page)).length;
          await inputMove(page, priorMove, 'click', level.board.length);
          expect((await effectsPlayed(page)).slice(start)).toEqual([files.item_pickup, files.item_place]);
        }
        const start = (await effectsPlayed(page)).length;
        const eventStart = (await audioEvents(page)).length;
        const from = slotPoint(move.from, level.board.length);
        const to = slotPoint(move.to, level.board.length);
        await click(page, from.x, from.y);
        expect((await effectsPlayed(page)).slice(start)).toEqual([files.item_pickup]);
        await click(page, to.x, to.y);
        const expectedEvents: AudioEffect[] = [
          'item_pickup',
          ...(matches ? ['match_three' as const] : []),
          'shelf_reveal',
        ];
        const expected = expectedEvents.map(event => files[event]);
        await expect.poll(async () => (await effectsPlayed(page)).slice(start)).toEqual(expected);
        expect((await readSave(page))?.active?.moves).toEqual([...history, move]);

        // Undo is disabled until the complete reveal animation has settled.
        await expect.poll(async () => {
          await gameControl(page, 0, level.board.length);
          return (await readSave(page))?.active?.moves;
        }).toEqual(history);
        expect((await effectsPlayed(page)).slice(start)).toEqual([...expected, files.ui_click]);
        expect((await audioEvents(page)).slice(eventStart)).toEqual([...expectedEvents, 'ui_click']);
        expect(await page.evaluate(() => ({
          pickup: window.studioAudio.sharedClipOverlaps,
          match: window.studioAudio.matchRevealOverlaps,
        }))).toEqual({ pickup: 0, match: 0 });
      });
    }
  });
});

for (const locale of ['ru', 'en'] as const) {
  test(`help modal fits the viewport and keeps its rules apart in ${locale}`, async ({ page }) => {
    await mocked(page, locale);
    await openWithStudioProbe(page, scene => { window.studioScene = scene; });
    const main = canvas(page, word(locale, 'mainMenu'));
    const help = canvas(page, word(locale, 'help'));
    const ruleKeys = ['help1', 'help2', 'help3', 'help4'] as const;
    const labels = {
      title: word(locale, 'help'),
      rules: ruleKeys.map(key => word(locale, key)),
      close: word(locale, 'close'),
    };

    await expect(main).toBeVisible();
    for (const viewport of [
      { width: 393, height: 852 }, { width: 320, height: 740 },
      { width: 393, height: 580 }, { width: 1366, height: 768 },
    ]) {
      await test.step(`${viewport.width}×${viewport.height}`, async () => {
        await page.setViewportSize(viewport);
        await expect.poll(() => page.evaluate(() => {
          const { width, height } = window.studioScene.scale.displaySize;
          return { width, height };
        })).toEqual(viewport);
        await click(page, columns(2, 16).center(1), 687);
        await expect(help).toBeVisible();

        const layout = await page.evaluate(({ title, rules, close }) => {
          const scene = window.studioScene;
          const [layer] = scene.children.list as Phaser.GameObjects.Container[];
          const images = layer.list.filter(item => item.type === 'Image') as Phaser.GameObjects.Image[];
          const texts = layer.list.filter(item => item.type === 'Text') as Phaser.GameObjects.Text[];
          const label = (value: string) => texts.filter(text => text.text === value).at(-1)!;
          const rect = (item: Phaser.GameObjects.Image | Phaser.GameObjects.Text, pad = 0) => {
            const { left, right, top, bottom } = item.getBounds();
            return { left: left + pad, right: right - pad, top: top + pad, bottom: bottom - pad,
              x: item.x, y: item.y };
          };
          const camera = scene.cameras.main;
          const start = camera.getWorldPoint(0, 0);
          const end = camera.getWorldPoint(camera.width, camera.height);
          return {
            viewport: { left: start.x, top: start.y, right: end.x, bottom: end.y },
            panel: rect(images.find(image => image.texture.key.startsWith('surface-panel-'))!, 8),
            title: rect(label(title)),
            rules: rules.map(value => rect(label(value))),
            icons: ['pear', 'jam', 'tea', 'honey'].map(good => rect(images.find(image => image.texture.key === good)!)),
            close: rect(label(close)),
            button: rect(images.find(image => image.texture.key.startsWith('surface-honey-341x'))!, 8),
          };
        }, labels);
        const { panel, title, rules, icons, close, button } = layout;
        const rows = rules.map((rule, index) => ({
          top: Math.min(rule.top, icons[index].top),
          bottom: Math.max(rule.bottom, icons[index].bottom),
        }));
        const gaps = rows.slice(1).map((row, index) => row.top - rows[index].bottom);
        for (const gap of gaps) {
          expect(gap).toBeGreaterThanOrEqual(12);
          expect(gap).toBeCloseTo(gaps[0]);
        }
        for (const [index, rule] of rules.entries()) {
          expect(rule.left).toBe(rules[0].left);
          expect(icons[index].y).toBe(rule.y);
          expect(rule.left - icons[index].right).toBeGreaterThan(0);
          expect(rule.left - icons[index].right).toBe(rules[0].left - icons[0].right);
          expect(icons[index].left).toBeGreaterThan(panel.left);
          expect(rule.right).toBeLessThan(panel.right);
        }
        expect(panel.y).toBe(studioHeight / 2);
        expect(title.x).toBe(panel.x);
        expect(button.x).toBe(panel.x);
        expect(close.y).toBe(button.y);
        expect(Math.abs((title.top - panel.top) - (panel.bottom - button.bottom))).toBeLessThanOrEqual(3);
        expect(rows[0].top - title.bottom).toBeGreaterThanOrEqual(12);
        expect(button.top - rows.at(-1)!.bottom).toBeGreaterThanOrEqual(12);
        expect(panel.top).toBeGreaterThan(layout.viewport.top);
        expect(panel.bottom).toBeLessThan(layout.viewport.bottom);
        expect(panel.left).toBeGreaterThan(layout.viewport.left);
        expect(panel.right).toBeLessThan(layout.viewport.right);
        await click(page, button.x, button.y);
        await expect(main).toBeVisible();
      });
    }
  });

  test(`game layout keeps the header, text, shelves and controls apart in ${locale}`, async ({ page }) => {
    await mocked(page, locale);
    const cleared = LEVELS.map(level => level.id);
    await page.addInitScript(({ key, cleared }) => {
      if (!localStorage.getItem(key)) {
        localStorage.setItem(key, JSON.stringify({
          version: 2, cleared, endlessRecord: Number.MAX_SAFE_INTEGER,
        }));
      }
    }, { key: saveKey, cleared });
    await openWithStudioProbe(page, scene => { window.studioScene = scene; });
    const main = canvas(page, word(locale, 'mainMenu'));
    const campaign = canvas(page, word(locale, 'campaign'));
    const selection = canvas(page, word(locale, 'chapters'));
    const game = canvas(page, word(locale, 'level'));
    const arcade = canvas(page, word(locale, 'arcade'));

    const check = async (count: number, mode: 'campaign' | 'arcade') => {
      const layout = await page.evaluate(() => {
        const [layer] = window.studioScene.children.list as Phaser.GameObjects.Container[];
        const rect = (item: Phaser.GameObjects.Image | Phaser.GameObjects.Text, pad = 0) => {
          const bounds = item.getBounds();
          return { x: item.x, left: bounds.left + pad, right: bounds.right - pad,
            top: bounds.top + pad, bottom: bounds.bottom - pad };
        };
        const textures = layer.list.filter(item => item.type === 'Image') as Phaser.GameObjects.Image[];
        const surfaces = textures.filter(item => item.texture.key.startsWith('surface-')).map(item => rect(item, 8));
        const [back, settings, ...panels] = surfaces;
        const shelves = textures.filter(item => item.texture.key === 'shelf').map(item => rect(item));
        const labels = (layer.list.filter(item => item.type === 'Text') as Phaser.GameObjects.Text[])
          .filter(item => item.text).map(item => rect(item));
        const firstShelfTop = Math.min(...shelves.map(shelf => shelf.top));
        const lastShelfBottom = Math.max(...shelves.map(shelf => shelf.bottom));
        return {
          back, settings, shelves, firstShelfTop, lastShelfBottom,
          toolbar: panels.filter(rect => rect.top > lastShelfBottom),
          info: panels.filter(rect => rect.bottom < firstShelfTop),
          headerLabels: labels.filter(rect => rect.bottom < firstShelfTop),
        };
      });
      const { back, settings, shelves, toolbar, firstShelfTop, lastShelfBottom, headerLabels, info } = layout;
      expect(shelves).toHaveLength(count);
      expect(back.left).toBe(compositionLeft);
      expect(settings.right).toBe(compositionRight);
      expect(back.top).toBe(settings.top);
      expect(headerLabels[0].x).toBe(240);
      expect(headerLabels[0].left).toBeGreaterThan(back.right);
      expect(headerLabels[0].right).toBeLessThan(settings.left);
      expect(headerLabels[1].top).toBeGreaterThan(back.bottom);
      for (const rect of [...headerLabels.slice(1), ...info]) {
        expect(rect.bottom).toBeLessThanOrEqual(firstShelfTop - 16);
      }
      for (const rect of info) {
        expect(rect.left).toBe(compositionLeft);
        expect(rect.right).toBe(compositionRight);
      }
      expect(toolbar).toHaveLength(mode === 'arcade' ? 2 : 3);
      expect(toolbar[0].left).toBe(compositionLeft);
      expect(toolbar.at(-1)!.right).toBe(compositionRight);
      for (const [index, rect] of toolbar.entries()) {
        expect(rect.top - lastShelfBottom).toBe(21);
        expect(rect.bottom).toBeLessThan(studioHeight);
        expect(rect.right - rect.left).toBe(toolbar[0].right - toolbar[0].left);
        if (index) expect(rect.left - toolbar[index - 1].right).toBe(12);
      }
    };

    for (const [index, id] of [1, 3, 4, 7, 11, 18].entries()) {
      // Cover each shelf count, instructional copy and chapter at changing viewport sizes.
      const [width, height] = [[320, 569], [414, 896], [1280, 800]][index % 3];
      await page.setViewportSize({ width, height });
      await expect(main).toBeVisible();
      await click(page, 240, 590);
      await expect(campaign).toBeVisible();
      await click(page, 240, campaignLayout.levelsY);
      await expect(selection).toBeVisible();
      const level = LEVELS[id - 1];
      await click(page, 101 + level.chapter * 139, 148);
      await expect(selection).toBeVisible();
      await page.evaluate(() => new Promise(requestAnimationFrame));
      const position = (id - 1) % 6;
      await click(page, 142 + position % 2 * 196, 356 + Math.floor(position / 2) * 136);
      if (index > 0) {
        await expect(canvas(page, word(locale, 'replaceTitle'))).toBeVisible();
        await click(page, 333, 474);
      }
      await expect(game).toBeVisible();
      await check(level.board.length, 'campaign');
      await click(page, navigation.backX, gameHeaderY(level.board.length));
    }
    await expect(main).toBeVisible();
    await click(page, 240, 501);
    await expect(arcade).toBeVisible();
    await check(6, 'arcade');
    await page.setViewportSize({ width: 393, height: 852 });
    await check(6, 'arcade');
  });
}

test.describe('high-density canvas', () => {
  test.use({ deviceScaleFactor: 2 });
  test('full-viewport canvas keeps the portrait controls reachable without scrolling or zooming', async ({ page }) => {
    await page.goto('./');
    await expect(canvas(page, 'Main menu')).toBeVisible();
    for (const [width, height] of [[320, 569], [360, 640], [393, 852], [480, 800], [1280, 800], [852, 393]]) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => canvas(page, 'Main menu').boundingBox()).toEqual({ x: 0, y: 0, width, height });
      await click(page, 142, 687);
      await expect(canvas(page, 'Settings')).toBeVisible();
      await click(page, 240, 566);
      await expect(canvas(page, 'Main menu')).toBeVisible();
      const state = await page.evaluate(() => ({
        horizontal: document.documentElement.scrollWidth, vertical: document.documentElement.scrollHeight,
        backingRatio: document.querySelector('canvas')!.width / document.querySelector('canvas')!.height, zoom: visualViewport?.scale,
      }));
      expect(state.horizontal).toBeLessThanOrEqual(width);
      expect(state.vertical).toBeLessThanOrEqual(height);
      expect(state.backingRatio).toBeCloseTo(width / height, 2);
      expect(state.zoom).toBe(1);
    }
  });
});

test('settings dim both gutters and safe areas through a live landscape resize', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('./');
  await enter(page);
  await page.addStyleTag({ content: 'body { --safe-left: 38px; --safe-right: 7px; --safe-top: 18px; --safe-bottom: 28px; }' });
  await page.setViewportSize({ width: 1278, height: 800 });
  await expect.poll(async () => (await canvas(page, 'Level').boundingBox())?.width).toBe(1278);

  const cornerLight = async (label: string) => {
    const image = await loadImage(await canvas(page, label).screenshot({ scale: 'css' }));
    const context = createCanvas(image.width, image.height).getContext('2d');
    context.drawImage(image, 0, 0);
    return [[2, 2], [image.width - 3, 2], [2, image.height - 3], [image.width - 3, image.height - 3]]
      .map(([x, y]) => context.getImageData(x, y, 1, 1).data[0]);
  };

  const initial = await cornerLight('Level');
  await click(page, navigation.settingsX, gameHeaderY(3));
  await expect(canvas(page, 'Settings')).toBeVisible();
  const dimmed = await cornerLight('Settings');
  dimmed.forEach((value, index) => expect(initial[index] - value).toBeGreaterThan(60));

  await page.setViewportSize({ width: 852, height: 393 });
  await expect.poll(async () => (await canvas(page, 'Settings').boundingBox())?.width).toBe(852);
  const rotated = await cornerLight('Settings');
  rotated.forEach(value => expect(value).toBeLessThan(180));
  await page.mouse.click(18, 16);
  await expect(canvas(page, 'Settings')).toBeVisible();
  await click(page, 240, 566);
  const restored = await cornerLight('Level');
  restored.forEach((value, index) => expect(value - rotated[index]).toBeGreaterThan(60));
});

test.describe('touch emulation', () => {
  test.use({ hasTouch: true, deviceScaleFactor: 2 });
  test('a cleared shelf receives visible goods, which can move and survive reload and rewarded Undo', async ({ page, browserName }) => {
    await page.setViewportSize({ width: 480, height: 800 });
    await mocked(page);
    const before = await savedForRestock(page);
    await page.goto('./');

    await expect(canvas(page, 'Main menu')).toBeVisible();
    await click(page, 240, 501);
    const screen = canvas(page, 'Arcade');
    await expect(screen).toBeVisible();
    const model = EndlessSession.restore(before)!;
    const delivery = model.move(clearForRestock)!;
    const front = delivery.board[0].front;
    expect(delivery.supplied).toContain(0);
    expect(front.filter(Boolean)).toHaveLength(2);
    const sample = async (shelf: number) => {
      const center = slotPoint({ shelf, slot: 1 }, 6);
      const corner = await point(page, center.x - 93, center.y - 34);
      return page.screenshot({ clip: { ...corner, width: 186, height: 59 }, scale: 'css' });
    };
    const clearedShelfBefore = await sample(0);
    const otherShelfBefore = await sample(2);

    await endlessTurn(page, clearForRestock, 'drag');
    await expect.poll(async () => (await readSave(page))?.endless).toEqual(model.snapshot());
    await expect(screen).toHaveAttribute('aria-busy', 'false');
    expect((await sample(0)).equals(clearedShelfBefore)).toBe(false);
    expect((await sample(2)).equals(otherShelfBefore)).toBe(true);
    const supplied = model.snapshot();

    await page.reload();
    await expect(canvas(page, 'Main menu')).toBeVisible();
    await click(page, 240, 501);
    await expect(screen).toBeVisible();
    expect((await readSave(page))?.endless).toEqual(supplied);
    await gameControl(page, 0, 6);
    await expect(canvas(page, 'Undo the last move?')).toBeVisible();
    await click(page, 333, 474);
    await expect.poll(() => mockValue(page, mock => mock.rewarded.length)).toBe(1);
    await mockValue(page, mock => {
      mock.rewarded[0].onRewarded();
      mock.rewarded[0].onClose(true);
    });
    await expect.poll(async () => (await readSave(page))?.endless).toEqual(before);
    const tapOrClick = browserName === 'firefox' ? 'click' : 'tap';
    await endlessTurn(page, clearForRestock, tapOrClick);
    await expect.poll(async () => (await readSave(page))?.endless).toEqual(supplied);
    const useDeliveredGood = { from: { shelf: 0, slot: front.findIndex(Boolean) }, to: { shelf: 2, slot: 2 } };
    expect(model.move(useDeliveredGood)).toBeTruthy();
    await endlessTurn(page, useDeliveredGood, tapOrClick);
    await expect.poll(async () => (await readSave(page))?.endless).toEqual(model.snapshot());
  });

  test('Arcade supports touch and leaves the run intact when standalone has no ads', async ({ page, browserName }) => {
    if (browserName === 'firefox') test.skip(true, 'Playwright touchscreen.tap is unavailable in Firefox.');
    await page.setViewportSize({ width: 480, height: 800 });
    await seededEndless(page, supplySeed);
    await page.goto('./');
    await expect(canvas(page, 'Main menu')).toBeVisible();
    await tap(page, 240, 501);
    await expect(canvas(page, 'Arcade')).toBeVisible();
    const model = EndlessSession.start(supplySeed);
    expect(model.move(supplyPath[0])).toBeTruthy();
    await endlessTurn(page, supplyPath[0], 'tap');
    await expect.poll(async () => (await readSave(page))?.endless).toEqual(model.snapshot());
    await expect(canvas(page, 'Arcade')).toHaveAttribute('aria-busy', 'false');

    await gameControl(page, 0, 6, 'tap');
    await expect(canvas(page, 'Undo the last move?')).toBeVisible();
    await tap(page, 333, 474);
    await expect(canvas(page, 'Arcade')).toHaveAttribute('aria-description', 'Ad unavailable. Try again later.');
    expect((await readSave(page))?.endless).toEqual(model.snapshot());

    await gameControl(page, 1, 6, 'tap');
    await expect(canvas(page, 'Start a new run?')).toBeVisible();
    await tap(page, 146, 474);
    await expect(canvas(page, 'Arcade')).toBeVisible();
    expect((await readSave(page))?.endless).toEqual(model.snapshot());
    await gameControl(page, 1, 6, 'tap');
    await expect(canvas(page, 'Start a new run?')).toBeVisible();
    await tap(page, 333, 474);
    await expect(canvas(page, 'Arcade')).toBeVisible();
    expect((await readSave(page))?.endless?.history).toEqual([]);
  });

  test('taps and native drag place goods', async ({ page, browserName }) => {
    if (browserName === 'firefox') test.skip(true, 'Playwright touchscreen.tap is unavailable in Firefox.');
    if (audioAssets.enabled) await observeNativeAudio(page);
    await page.goto('./');
    await expect(canvas(page, 'Main menu')).toBeVisible();
    await tap(page, 240, 590);
    await expect(canvas(page, 'Campaign')).toBeVisible();
    if (audioAssets.enabled) {
      await expect.poll(async () => (await musicState(page)).time).toBeGreaterThan(0.1);
      expect((await musicState(page)).starts).toBe(1);
    }
    await tap(page, 240, campaignLayout.primaryY);
    await expect(canvas(page, 'Level')).toBeVisible();
    const move = LEVELS[0].solution[0];
    await inputMove(page, move, 'tap');
    await expect.poll(async () => (await readSave(page))?.active?.moves).toEqual([move]);
    if (browserName === 'chromium') {
      await page.waitForTimeout(440);
      await gameControl(page, 0, 3, 'tap');
      const from = slotPoint(move.from, 3), to = slotPoint(move.to, 3);
      const a = await point(page, from.x, from.y), b = await point(page, to.x, to.y);
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [a] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [b] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect.poll(async () => (await readSave(page))?.active?.moves).toEqual([move]);
    }
  });
});
